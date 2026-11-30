const FEATURES = [
  {
    label: "Plan",
    title: "From a blank page to a reviewable plan",
    body: "Build the brief, script, storyboard, and scene plan in one project. Grounded modes keep sources and claims attached to the ideas they support.",
  },
  {
    label: "Produce",
    title: "Media, narration, and renders in one workspace",
    body: "Attach private footage, search stock, generate images, record narration, transcribe interviews, assemble clips, and render the final cut.",
  },
  {
    label: "Collaborate",
    title: "Review the exact version you approved",
    body: "Invite editors, admins, and reviewers. Comments live beside the project, and approval is bound to a content fingerprint so a later edit cannot silently inherit it.",
  },
  {
    label: "Ship",
    title: "Formats, languages, publishing, and APIs",
    body: "Prepare vertical, square, and horizontal plans; keep a language variant and its glossary; connect a YouTube channel when credentials are ready; and expose scoped jobs through API keys and signed webhooks.",
  },
];

const STEPS = [
  ["1", "Brief", "Describe the audience, goal, tone, and evidence you have."],
  ["2", "Script", "Turn the brief into a scene-by-scene script with timing."],
  ["3", "Storyboard", "Arrange visuals, attach media, and check the pre-render list."],
  ["4", "Render", "Narrate, render, review the cut, and export or publish."],
];

const TRUST = [
  "Private media is served through short-lived signed URLs.",
  "Provider keys and service-role credentials stay server-side.",
  "Every project route checks the signed-in owner or workspace role.",
  "Account export and deletion are built in, not support tickets.",
];

export function LandingPage() {
  return (
    <div className="landing">
      <header className="landing-header">
        <a className="landing-brand" href="/" aria-label="StoryFrame home">
          <span className="landing-mark" aria-hidden="true">
            SF
          </span>
          StoryFrame
        </a>
        <nav className="landing-nav" aria-label="Primary">
          <a href="#product">Product</a>
          <a href="#workflow">Workflow</a>
          <a href="#trust">Trust</a>
          <a className="landing-signin" href="/app">
            Open workspace
          </a>
        </nav>
      </header>

      <main>
        <section className="landing-hero" aria-labelledby="landing-heading">
          <div className="landing-hero-copy">
            <p className="eyebrow">AI video planning and production</p>
            <h1 id="landing-heading">
              One workspace from the first idea to the final cut.
            </h1>
            <p className="landing-lede">
              StoryFrame keeps the brief, script, storyboard, media, narration, review, and render in one
              versioned project — so the video you approve is the video you ship.
            </p>
            <div className="landing-actions">
              <a className="landing-button" href="/app">
                Start a project
              </a>
              <a className="landing-button landing-button-quiet" href="#workflow">
                See how it works
              </a>
            </div>
            <p className="landing-note">
              Sign in with email, or create an account from the workspace. Some provider-backed paths stay
              clearly demo-labeled until their credentials are connected.
            </p>
          </div>

          <div className="landing-board" aria-hidden="true">
            <div className="landing-board-top">
              <span />
              <span />
              <span />
              <em>Launch film · v12</em>
            </div>
            <div className="landing-board-body">
              <div className="landing-rail">
                {["Brief", "Script", "Board", "Media", "Render"].map((item, index) => (
                  <span className={index === 2 ? "landing-rail-active" : ""} key={item}>
                    {item}
                  </span>
                ))}
              </div>
              <div className="landing-canvas">
                <div className="landing-scene landing-scene-a">
                  <span>01 · Hook</span>
                  <strong>Why this matters now</strong>
                </div>
                <div className="landing-scene landing-scene-b">
                  <span>02 · Proof</span>
                  <strong>The test, and what it showed</strong>
                </div>
                <div className="landing-scene landing-scene-c">
                  <span>03 · Close</span>
                  <strong>One next step</strong>
                </div>
                <div className="landing-timeline">
                  <span />
                  <span />
                  <span />
                  <span />
                  <i>00:42</i>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="landing-section" id="product" aria-labelledby="product-heading">
          <div className="landing-section-heading">
            <p className="eyebrow">Everything in one place</p>
            <h2 id="product-heading">A production workspace, not a chat window.</h2>
            <p>
              The planning conversation is only the beginning. StoryFrame carries the decisions through the
              media, the timeline, the review, and the export.
            </p>
          </div>
          <div className="landing-features">
            {FEATURES.map((feature) => (
              <article className="landing-feature" key={feature.label}>
                <span className="landing-feature-label">{feature.label}</span>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="landing-section landing-workflow" id="workflow" aria-labelledby="workflow-heading">
          <div className="landing-section-heading">
            <p className="eyebrow">The workflow</p>
            <h2 id="workflow-heading">Four steps. One saved source of truth.</h2>
          </div>
          <ol className="landing-steps">
            {STEPS.map(([number, title, body]) => (
              <li key={number}>
                <span className="landing-step-number">{number}</span>
                <div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing-section landing-trust" id="trust" aria-labelledby="trust-heading">
          <div>
            <p className="eyebrow">Built for real accounts</p>
            <h2 id="trust-heading">Your work stays yours.</h2>
            <p>
              StoryFrame is designed around private projects, owner-scoped access, and an account lifecycle
              you can actually use.
            </p>
          </div>
          <ul>
            {TRUST.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>

        <section className="landing-cta" aria-labelledby="cta-heading">
          <div>
            <h2 id="cta-heading">Ready to make the next cut?</h2>
            <p>Open the workspace and start with a brief, a product ad, or footage you already have.</p>
          </div>
          <a className="landing-button" href="/app">
            Open the workspace
          </a>
        </section>
      </main>

      <footer className="landing-footer">
        <span>© {new Date().getFullYear()} StoryFrame</span>
        <nav aria-label="Legal">
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
          <a href="/app">Workspace</a>
        </nav>
      </footer>
    </div>
  );
}
