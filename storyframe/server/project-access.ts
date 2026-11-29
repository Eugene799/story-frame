import { ApiError } from "./api-error";
import type { ProjectRecord } from "../shared/project-contract";
import type { TeamRole } from "../shared/studio-contract";
import type { ProjectStore } from "./projects";
import type { StudioStore } from "./studio-store";

/**
 * Project access for a workspace member.
 *
 * The owner id remains authoritative for every project row. A member gets an
 * effective-owner lookup from accepted workspace memberships, then the normal
 * owner-scoped project store is used. A missing shared project is answered
 * exactly like a missing owner project so an unaffiliated account cannot probe
 * project ids.
 *
 * The role comes from the same membership row. Routes and services pass a
 * capability-bearing context instead of a bare owner id, so every project
 * operation has to name the access it relies on.
 */
export type ProjectRole = "owner" | TeamRole;

export type ProjectCapability = "read" | "review" | "edit" | "spend" | "delete";

export interface ProjectAccess {
  /** The authenticated caller. */
  actorId: string;
  /** The account that owns the project rows and the provider spend. */
  ownerId: string;
  /** The actor's role in this workspace. */
  role: ProjectRole;
}

export interface ProjectAccessContext extends ProjectAccess {
  require(capability: ProjectCapability): void;
}

/** Resolves a project id into an already-checked access context. */
export type ProjectAccessResolver = (projectId: string) => Promise<ProjectAccessContext>;

export interface ProjectAccessStore extends ProjectStore {
  /** Workspace owner ids the user accepted an invitation into. */
  workspacesFor(userId: string): Promise<string[]>;
  /** The account that owns the project, after membership resolution. */
  ownerFor(userId: string, projectId: string): Promise<string>;
  /** The effective owner and the actor's role for one project. */
  accessFor(userId: string, projectId: string): Promise<ProjectAccess>;
}

interface WorkspaceMembership {
  ownerId: string;
  role: TeamRole;
}

function isProjectNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.code === "PROJECT_NOT_FOUND";
}

/** Unknown or missing roles fall back to the least-privileged member role. */
export function normalizeProjectRole(value: unknown): TeamRole {
  return value === "admin" || value === "editor" || value === "reviewer" ? value : "reviewer";
}

export function canEditProject(role: ProjectRole): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

/** A shared project can only be deleted by its owner. */
export function canDeleteProject(role: ProjectRole): boolean {
  return role === "owner";
}

/** Members never spend the owner's provider budget. */
export function canSpendProjectCredits(role: ProjectRole): boolean {
  return role === "owner";
}

export function hasProjectCapability(role: ProjectRole, capability: ProjectCapability): boolean {
  switch (capability) {
    case "read":
    case "review":
      return true;
    case "edit":
      return canEditProject(role);
    case "spend":
      return canSpendProjectCredits(role);
    case "delete":
      return canDeleteProject(role);
  }
}

const CAPABILITY_MESSAGES: Record<ProjectCapability, string> = {
  read: "This workspace role cannot read this project.",
  review: "This workspace role cannot review this project.",
  edit: "This workspace role has read-only access to the project.",
  spend: "Only the workspace owner can spend this workspace's provider credits.",
  delete: "Only the workspace owner can delete this project.",
};

export function projectAccessContext(access: ProjectAccess): ProjectAccessContext {
  return {
    ...access,
    require(capability) {
      if (!hasProjectCapability(access.role, capability)) {
        throw new ApiError(403, "WORKSPACE_ROLE_FORBIDDEN", CAPABILITY_MESSAGES[capability]);
      }
    },
  };
}

/** A public API key always acts as its own owner, never as a workspace member. */
export function ownerProjectAccess(ownerId: string): ProjectAccessContext {
  return projectAccessContext({ actorId: ownerId, ownerId, role: "owner" });
}

export function createProjectAccessStore(
  raw: ProjectStore,
  studio: StudioStore,
): ProjectAccessStore {
  async function membershipsFor(userId: string): Promise<WorkspaceMembership[]> {
    const rows = await studio.list(userId, "workspace_member");
    const byOwner = new Map<string, TeamRole>();
    for (const row of rows) {
      const ownerId = row.data.workspaceOwnerId;
      const memberId = row.data.memberId;
      if (typeof ownerId !== "string" || ownerId.length === 0) continue;
      if (typeof memberId !== "string" || memberId.length === 0) continue;
      if (byOwner.has(ownerId)) continue;
      // The team member row is authoritative. A revoked status blocks access
      // even when the workspace_member cleanup row survived a failed delete.
      const member = await studio.get(ownerId, "team_member", memberId);
      if (!member || member.data.status !== "active" || member.data.userId !== userId) continue;
      byOwner.set(ownerId, normalizeProjectRole(member.data.role));
    }
    return [...byOwner].map(([ownerId, role]) => ({ ownerId, role }));
  }

  async function workspacesFor(userId: string): Promise<string[]> {
    return (await membershipsFor(userId)).map((membership) => membership.ownerId);
  }

  async function resolveProject(
    userId: string,
    projectId: string,
  ): Promise<ProjectAccess & { project: ProjectRecord }> {
    try {
      return {
        actorId: userId,
        ownerId: userId,
        role: "owner",
        project: await raw.get(userId, projectId),
      };
    } catch (error) {
      if (!isProjectNotFound(error)) throw error;
      for (const membership of await membershipsFor(userId)) {
        try {
          return {
            actorId: userId,
            ...membership,
            project: await raw.get(membership.ownerId, projectId),
          };
        } catch (candidate) {
          if (!isProjectNotFound(candidate)) throw candidate;
        }
      }
      throw error;
    }
  }

  async function effectiveOwner(userId: string, projectId: string): Promise<string> {
    return (await resolveProject(userId, projectId)).ownerId;
  }

  return {
    workspacesFor,
    ownerFor: effectiveOwner,
    accessFor: async (userId, projectId) => {
      const { actorId, ownerId, role } = await resolveProject(userId, projectId);
      return { actorId, ownerId, role };
    },

    list: async (userId, limit) => {
      const own = await raw.list(userId, limit);
      const shared: Awaited<ReturnType<ProjectStore["list"]>> = [];
      for (const ownerId of await workspacesFor(userId)) {
        shared.push(...(await raw.list(ownerId, limit)));
      }
      const byId = new Map(own.map((project) => [project.id, project]));
      for (const project of shared) {
        if (!byId.has(project.id)) byId.set(project.id, project);
      }
      return [...byId.values()]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, limit);
    },

    get: async (userId, projectId) => (await resolveProject(userId, projectId)).project,
    create: async (userId, write) => raw.create(userId, write),
    update: async (userId, projectId, update) =>
      raw.update(await effectiveOwner(userId, projectId), projectId, update),
    listRevisions: async (userId, projectId, limit) =>
      raw.listRevisions(await effectiveOwner(userId, projectId), projectId, limit),
    getRevision: async (userId, projectId, revision) =>
      raw.getRevision(await effectiveOwner(userId, projectId), projectId, revision),
    remove: async (userId, projectId) => raw.remove(await effectiveOwner(userId, projectId), projectId),
  };
}
