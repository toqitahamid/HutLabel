import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import type { Ortho } from "./orthos";
import {
  DEFAULT_CONFIDENCE,
  type Confidence,
  type Hut,
  TEMP_HUT_PREFIX,
  isTempHutId,
} from "./huts/model";
import {
  adjustedBox,
  boxColumns,
  candidateBox,
  labelledBoxes,
  nextUnreviewedId,
  partitionQueue,
  restoreVerdict,
  reviewedCount,
  sameBox,
  stepCandidateId,
  verdictChange,
  type Box,
  type Candidate,
  type CandidateSummary,
  type Verdict,
} from "./candidates/model";
import { resolveKey } from "./keymap";
import { OrthoMap } from "./viewer/OrthoMap";
import { AttributePanel } from "./huts/AttributePanel";
import { CandidatePanel } from "./candidates/CandidatePanel";
import { makeHutBackend } from "./cloud/hut-backend";
import { makeCandidateBackend } from "./cloud/candidate-backend";
import { useAccount } from "./cloud/AuthGate";
import { AdminPanel } from "./cloud/AdminPanel";
import {
  EMPTY_HISTORY,
  dropEntry,
  invertForRedo,
  invertForUndo,
  recordChange,
  remapEntry,
  remapHistory,
  settleRedo,
  settleUndo,
  takeRedo,
  takeUndo,
  updateEntry,
  type HistoryState,
} from "./huts/history";

// Global shortcuts must ignore keystrokes meant for a text field elsewhere in
// the app (e.g. the admin panel's inputs, or the magnifier's zoom slider).
// Same guard OrthoMap uses for its own keys (Space, Z, [ / ]), kept in
// lockstep so no input field is ever shadowed.
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "SELECT" ||
    tag === "TEXTAREA" ||
    target.isContentEditable
  );
}

// First-visit welcome card, gated on this localStorage flag so it shows once
// per browser rather than nagging on every load. Reads/writes are guarded —
// private-mode Safari throws on any localStorage access — and a failure is
// treated as "already welcomed" so a blocked browser never gets stuck
// re-showing the card.
const WELCOME_STORAGE_KEY = "hutlabel:welcomed";

function readWelcomed(): boolean {
  try {
    return localStorage.getItem(WELCOME_STORAGE_KEY) != null;
  } catch {
    return true;
  }
}

function markWelcomed(): void {
  try {
    localStorage.setItem(WELCOME_STORAGE_KEY, "1");
  } catch {
    // Private-mode Safari etc. — nothing to persist, nothing to do.
  }
}

// Sections for the keyboard-help modal (`?`), grouped the way FlagLabel's
// KeyboardHelp groups its own — one row per action, keys rendered in a <kbd>.
// Space, Z and [ / ] live in OrthoMap; listed here too since they're still
// part of the app's one shortcut surface from the labeler's point of view.
const HELP_SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Labeling",
    rows: [
      ["Draw box", "drag"],
      ["Hold to pan", "Space"],
      ["Undo", "⌘Z"],
      ["Redo", "⌘⇧Z"],
    ],
  },
  {
    title: "Selected hut",
    rows: [
      ["Toggle confidence", "C"],
      ["Delete", "Del / ⌫"],
      ["Deselect", "Esc"],
    ],
  },
  {
    title: "Navigation",
    rows: [
      ["Previous / next ortho", "← / →"],
      ["Reset view", "0"],
      ["Zoom", "scroll / + −"],
    ],
  },
  {
    title: "Magnifier",
    rows: [
      ["Toggle", "Z"],
      ["Zoom level − / +", "[ / ]"],
    ],
  },
  // Review mode (the "Review candidates" toggle) rebinds a handful of keys and
  // parks the labeling ones; listed here so the one shortcut surface stays one
  // surface. Note [ / ] mean prev/next candidate there, not magnifier zoom.
  {
    title: "Candidate review",
    rows: [
      ["Hut / not hut / unsure", "Y / N / U"],
      ["Clear my verdict", "⌫"],
      ["Previous / next candidate", "K / J"],
      ["Same, alternate keys", "[ / ]"],
      ["Show / hide existing labels", "L"],
      ["Show / hide already-labelled candidates", "H"],
    ],
  },
  {
    title: "Help",
    rows: [
      ["Open", "?"],
      ["Close", "Esc"],
    ],
  },
];

// Keyboard-shortcut reference, ported from FlagLabel's KeyboardHelp. Backdrop
// click, the × button, and Esc (handled by App's keydown effect) all close it.
function KeyboardHelp({
  onClose,
  onShowWelcome,
}: {
  onClose: () => void;
  onShowWelcome: () => void;
}) {
  return (
    <div className="help-backdrop" onClick={onClose}>
      <div
        className="help-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Keyboard reference"
      >
        <div className="help-header">
          <div className="help-title">HutLabel · Keyboard reference</div>
          <button
            className="help-close"
            onClick={onClose}
            aria-label="Close"
            title="Esc"
          >
            ×
          </button>
        </div>

        <p className="help-intro">
          Drag on the map to draw a box around a hut (hold Space to pan) — the
          magnifier and shortcuts below stay live the whole time.
        </p>

        <div className="help-grid">
          {HELP_SECTIONS.map((section) => (
            <div key={section.title} className="help-section">
              <div className="help-section-title">{section.title}</div>
              <dl className="help-rows">
                {section.rows.map(([action, keys]) => (
                  <div key={action} className="help-row">
                    <dt>{action}</dt>
                    <dd>
                      <kbd>{keys}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>

        <div className="help-footer">
          <button type="button" className="help-footer-link" onClick={onShowWelcome}>
            Show welcome guide
          </button>
        </div>
      </div>
    </div>
  );
}

// One-time welcome card, shown on first visit (see WELCOME_STORAGE_KEY) and
// re-openable from the help modal's "Show welcome guide" link. Same
// backdrop/modal idiom as KeyboardHelp above — Esc and backdrop click both
// dismiss, handled the same way (backdrop here, Esc in App's keydown effect).
function WelcomeCard({
  onDismiss,
  onShowShortcuts,
}: {
  onDismiss: () => void;
  onShowShortcuts: () => void;
}) {
  // Autofocused so Enter dismisses immediately — the card is meant to get
  // out of the way fast, not demand a decision.
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  return (
    <div className="help-backdrop" onClick={onDismiss}>
      <div
        className="help-modal welcome-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Welcome to HutLabel"
      >
        <div className="help-header">
          <div className="help-title">Welcome to HutLabel</div>
          <button
            className="help-close"
            onClick={onDismiss}
            aria-label="Close"
            title="Esc"
          >
            ×
          </button>
        </div>

        <p className="help-intro">
          Label muskrat huts on drone orthomosaics by drawing boxes around them.
        </p>

        <ol className="welcome-steps">
          <li>Pick a site and visit in the left sidebar.</li>
          <li>Find a hut and drag to draw a box around it — it saves automatically.</li>
          <li>
            Press <kbd>Ctrl+Z</kbd> (<kbd>⌘Z</kbd> on Mac) to undo, or select a box and
            press <kbd>Delete</kbd>.
          </li>
        </ol>

        <p className="welcome-tips">
          Tip: hold <kbd>Space</kbd> to pan, scroll to zoom, and <kbd>Z</kbd> toggles the
          magnifier.
        </p>

        <div className="welcome-actions">
          <button type="button" className="btn" onClick={onShowShortcuts}>
            View shortcuts
          </button>
          <button type="button" className="btn primary" ref={primaryRef} onClick={onDismiss}>
            Start labeling
          </button>
        </div>
      </div>
    </div>
  );
}

// Titlebar brand mark: a bull's-eye, echoing the marker a placed hut draws on
// the map. Inherits `currentColor`; the titlebar tints it with the accent.
function HutMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth={1.7} />
      <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth={1.7} />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

function ChevronIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function SiteIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function VisitIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <circle cx="12" cy="9" r="3" />
      <path d="M12 21s6-5.5 6-10.5A6 6 0 0 0 6 10.5C6 15.5 12 21 12 21Z" />
    </svg>
  );
}

// Sidebar done indicator: a plain check, shown next to the hut-count badge
// once an admin has marked the ortho done (see doneStatusLabel below).
function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden>
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

// The sidebar's four display states, derived from done_at + hut_count rather
// than stored — there's no separate "in progress" column (see
// scripts/migrations/001-orthos-done-at.sql). Marking an ortho with zero huts
// done means surveyed-and-empty, not "not yet done".
function doneStatusLabel(doneAt: string | null | undefined, hutCount: number): string {
  if (doneAt == null) return hutCount > 0 ? "In progress" : "Unlabeled";
  return hutCount > 0 ? "Done" : "Done — no huts found";
}

export default function App() {
  const account = useAccount();
  // Constructed once on mount; `account` is stable by then (App only renders
  // inside a signed-in AuthGate in cloud mode, pass-through in local dev).
  const backendRef = useRef(makeHutBackend(account?.getToken ?? null));
  const candidateBackendRef = useRef(makeCandidateBackend(account?.getToken ?? null));

  const [orthos, setOrthos] = useState<Ortho[]>([]);
  const [activeOrtho, setActiveOrtho] = useState<Ortho | null>(null);
  const [huts, setHuts] = useState<Hut[]>([]);
  const [selectedHutId, setSelectedHutId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Undo/redo stacks, scoped to the active ortho — cleared whenever it
  // changes (see the huts-loading effect below), since entries reference hut
  // ids that only make sense within that ortho's row set.
  const [history, setHistory] = useState<HistoryState>(EMPTY_HISTORY);

  // Keyboard-help modal (`?`), and a reset-view "signal" that OrthoMap watches
  // (`0` shortcut) — a counter rather than a boolean so pressing it twice in a
  // row (already reset) still re-fits the view each time.
  const [helpOpen, setHelpOpen] = useState(false);
  // The review panel's own "?" dialog (src/candidates/ReviewHelp.tsx). Its
  // state lives here rather than in the panel for one reason: the keydown
  // effect below has to hand it the keyboard while it is open, exactly as it
  // does for the three modals above, or Y / N / U would land verdicts on a
  // candidate the reviewer cannot see behind it.
  const [reviewHelpOpen, setReviewHelpOpen] = useState(false);
  // First-visit welcome card (see WELCOME_STORAGE_KEY) — starts open only
  // when the browser has no "already welcomed" flag yet.
  const [welcomeOpen, setWelcomeOpen] = useState(() => !readWelcomed());
  // Web-only admin user-management panel (gated on account.isAdmin in the titlebar).
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  // Disables the Export button for the duration of the /api/export download.
  const [exporting, setExporting] = useState(false);
  // Disables the Mark done/Reopen button for the duration of that PATCH.
  const [markingDone, setMarkingDone] = useState(false);
  const [resetNonce, setResetNonce] = useState(0);

  // Candidate review. `reviewMode` is the mode switch: while it's on, hut
  // editing is off, the existing labels are drawn read-only (see labelsVisible
  // below), and the right rail and the keyboard belong to the candidate queue.
  // `candidateSummary` is loaded once
  // and only decides which orthos offer the mode at all (and what the toggle's
  // counter says), so a browsing labeler never pays for a per-ortho probe.
  const [reviewMode, setReviewMode] = useState(false);
  // Read by every hut-mutating handler below. A ref, not the state, because
  // those handlers are async: a review that starts while a createHut is in
  // flight must still be seen by the code that runs after the await, and a ref
  // costs no dependency churn on six callbacks.
  const reviewModeRef = useRef(false);
  reviewModeRef.current = reviewMode;
  // Which ortho is on screen RIGHT NOW, for the async verdict handler: its
  // closure was made before the reviewer arrowed away, so it cannot ask
  // `activeOrtho` whether its own ortho is still current.
  const activeOrthoIdRef = useRef<string | null>(null);
  activeOrthoIdRef.current = activeOrtho?.id ?? null;
  // Are this ortho's existing labels drawn while reviewing? Shown by default —
  // the owner asked to see what is already labeled — and `L` hides them again
  // for a pass that should be blind. UI state only: nothing persists it, and
  // what DOES persist is which way it was set when each verdict was given
  // (labels_visible, scripts/migrations/007-review-labels-visible.sql).
  const [labelsVisible, setLabelsVisible] = useState(true);
  // Read at call time by the two async writers below: the flag they must record
  // is the one in force when the reviewer decided, not the one their closure was
  // built with.
  const labelsVisibleRef = useRef(true);
  labelsVisibleRef.current = labelsVisible;
  // Are the candidates that sit on an existing label put back into the queue?
  // Off by default — hiding them is the point — and `H` turns them back on for
  // a reviewer who wants to look at what was skipped. Session state like
  // labelsVisible: nothing persists it, and it survives ortho nav so a reviewer
  // who asked to see them keeps seeing them on the next ortho.
  const [revealHidden, setRevealHidden] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [candidateSummary, setCandidateSummary] = useState<Map<string, CandidateSummary>>(
    new Map(),
  );
  // Hut-list row-click signal for OrthoMap's fly-to effect. `nonce` (not just
  // hutId) so clicking the ALREADY-selected row still re-fires it — see
  // handleFocusHut below and OrthoMap's focusRequest prop.
  const [focusRequest, setFocusRequest] = useState<{ hutId: string; nonce: number } | null>(
    null,
  );

  // OrthoMap's magnifier portals its panel + zoom-level slider into this DOM
  // node, rendered by AttributePanel at the top of the right rail — the same
  // position FlagLabel's zoom panel occupies. A ref callback (not a ref
  // object) so OrthoMap re-renders once the node exists, instead of racing it.
  const [zoomSlotEl, setZoomSlotEl] = useState<HTMLDivElement | null>(null);

  // Explorer-tree collapse state, keyed by site name. Default = all expanded
  // (empty set), mirroring FlagLabel's folder-sidebar tree.
  const [collapsedSites, setCollapsedSites] = useState<Set<string>>(new Set());

  // Load the ortho list once; auto-select the first so the map shows immediately.
  useEffect(() => {
    backendRef.current
      .listOrthos()
      .then((list) => {
        setOrthos(list);
        setActiveOrtho((prev) => prev ?? list[0] ?? null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Load huts whenever the active ortho changes, in review mode too: the map
  // draws them there now (the `L` toggle hides them again), so a reviewer can
  // see when a candidate duplicates a box the team already annotated. The
  // sidebar's per-ortho counts stay hidden throughout — a "0" next to an ortho
  // is the answer to the whole queue in one glance, which no drawn box is.
  useEffect(() => {
    if (!activeOrtho) return;
    let cancelled = false;
    setHuts([]);
    setSelectedHutId(null);
    setHistory(EMPTY_HISTORY);
    backendRef.current
      .listHuts(activeOrtho.id)
      .then((rows) => {
        if (!cancelled) setHuts(rows);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
    // Not keyed on reviewMode any more: the same huts serve both modes now, so
    // toggling review would only throw away a list it is about to re-fetch.
  }, [activeOrtho]);

  // Per-ortho candidate counts, loaded once. A failure here is deliberately NOT
  // shown in the error banner: before migration 004 is applied this route 500s,
  // and nothing else in the app depends on it — review mode simply never offers
  // itself, and labeling carries on untouched.
  useEffect(() => {
    candidateBackendRef.current
      .candidateSummary()
      .then((rows) => setCandidateSummary(new Map(rows.map((r) => [r.ortho_id, r]))))
      .catch((e) => console.warn("Candidate summary unavailable:", e));
  }, []);

  const selectedHut = useMemo(
    () => huts.find((h) => h.id === selectedHutId) ?? null,
    [huts, selectedHutId],
  );

  // The review queue, minus the candidates that sit on a box this reviewer has
  // already labelled. The rule is the client's because the pipeline's import
  // file knows nothing about the labels (see src/candidates/model.ts); review
  // mode already has the ortho's huts on hand, drawn or not — hiding a
  // candidate does not depend on `labelsVisible`, only on what exists.
  //
  // `queue` is what the reviewer walks: the map, the list, J / K, the
  // auto-advance and the progress counter all run off it, so she can never land
  // on a candidate she cannot see. `candidates` stays the full fetched list —
  // it is what the verdict and box-drag handlers look ids up in, and what the
  // hidden count is measured against.
  const hutBoxes = useMemo(() => labelledBoxes(huts), [huts]);
  const { visible: visibleCandidates, hidden: hiddenCandidates } = useMemo(
    () => partitionQueue(candidates, hutBoxes),
    [candidates, hutBoxes],
  );
  const queue = revealHidden ? candidates : visibleCandidates;

  // Hut-list row click: select the hut (same as clicking its map marker) AND
  // bump the focus nonce so OrthoMap flies/pans to it — every click bumps,
  // even a re-click on the row that's already selected, so "where was it
  // again?" always re-centers instead of being a no-op the second time.
  const handleFocusHut = useCallback((id: string) => {
    setSelectedHutId(id);
    setFocusRequest((prev) => ({ hutId: id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  // Same signal for a candidate: OrthoMap's fly-to effect resolves the id
  // against whichever list is on screen, so one mechanism serves both modes.
  const handleFocusCandidate = useCallback((id: string) => {
    setSelectedCandidateId(id);
    setFocusRequest((prev) => ({ hutId: id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  // Which ortho's queue the reviewer has already been landed on, so the effect
  // below can tell "no selection because nothing has loaded yet" from "no
  // selection because they pressed Esc". Null = land on the next queue that
  // arrives.
  const landedOrthoRef = useRef<string | null>(null);

  // Load the active ortho's candidates on entering review mode, and again when
  // the ortho changes while it's on (← / → nav keeps working there). Where the
  // reviewer LANDS is decided by the effect below instead of here: the huts
  // this queue is filtered against are fetched by their own effect, so the
  // rows arriving is not the moment the visible queue is known.
  useEffect(() => {
    if (!reviewMode || !activeOrtho) return;
    let cancelled = false;
    setCandidates([]);
    setSelectedCandidateId(null);
    landedOrthoRef.current = null;
    candidateBackendRef.current
      .listCandidates(activeOrtho.id)
      .then((rows) => {
        if (cancelled) return;
        // An ortho the pipeline proposed nothing for leaves the queue empty and
        // the rail saying so. Review mode STAYS ON: dropping out of it here
        // would hand the reviewer an editable map of someone else's labels
        // because their queue happened to be empty. Leaving review mode is
        // always an explicit act — the toggle.
        setCandidates(rows);
      })
      .catch((e) => {
        // Same reasoning as the empty case: surface the error, keep the mode.
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [reviewMode, activeOrtho]);

  // Keep the selection ON the visible queue. Two situations, one rule:
  //   - a queue has just arrived (or H has just revealed one) and the reviewer
  //     is standing nowhere -> land them on the first box they haven't judged;
  //   - the candidate they are standing on has become hidden -> the huts
  //     arrived after the candidates did, or H put the hidden ones away again
  //     while one was selected, or they dragged an unreviewed box onto an
  //     existing label. Move them to the next thing they can actually see.
  // Esc is the case this must NOT fight: it clears the selection deliberately,
  // and landedOrthoRef is what tells that apart from "nothing has loaded yet".
  useEffect(() => {
    if (!reviewMode || !activeOrtho || queue.length === 0) return;
    if (selectedCandidateId !== null && queue.some((c) => c.id === selectedCandidateId)) return;
    if (selectedCandidateId === null && landedOrthoRef.current === activeOrtho.id) return;
    landedOrthoRef.current = activeOrtho.id;
    handleFocusCandidate(nextUnreviewedId(queue, null) ?? queue[0].id);
  }, [reviewMode, activeOrtho, queue, selectedCandidateId, handleFocusCandidate]);

  const enterReviewMode = useCallback(() => {
    // Nothing of the labeling session survives into a blind review: drop the
    // hut selection so its box/handles are gone before the huts themselves are.
    setSelectedHutId(null);
    landedOrthoRef.current = null;
    setReviewMode(true);
  }, []);

  const exitReviewMode = useCallback(() => {
    setReviewMode(false);
    setCandidates([]);
    setSelectedCandidateId(null);
    landedOrthoRef.current = null;
    // The review "?" dialog unmounts with the panel, so a left-open flag would
    // otherwise keep swallowing keys in labeling mode with nothing on screen.
    setReviewHelpOpen(false);
  }, []);

  // Keep the toggle's "reviewed / total" counter in step with the live list.
  // Driven off `candidates` rather than folded in on the way out of review
  // mode, because ← / → moves to another ortho WITHOUT leaving the mode: an
  // exit-time fold missed every pass the reviewer navigated away from. Every
  // path that changes a verdict — including a failed write's rollback — lands
  // here for free.
  useEffect(() => {
    if (!reviewMode || candidates.length === 0) return;
    const orthoId = candidates[0].ortho_id; // one ortho's queue at a time
    const reviewed = reviewedCount(candidates);
    setCandidateSummary((prev) => {
      const row = prev.get(orthoId);
      if (!row || row.reviewed_count === reviewed) return prev;
      const next = new Map(prev);
      next.set(orthoId, { ...row, reviewed_count: reviewed });
      return next;
    });
  }, [candidates, reviewMode]);

  // One path for every verdict gesture — the Y / N / U / ⌫ keys and the rail's
  // buttons both land here. Optimistic-then-revert, the same rule the four hut
  // handlers follow.
  const handleVerdict = useCallback(
    async (candidateId: string, pressed: Verdict | "clear") => {
      const target = candidates.find((c) => c.id === candidateId);
      if (!target) return;
      const change = verdictChange(target.verdict, pressed);
      if (change.kind === "none") return; // re-pressing the current verdict
      const next = change.kind === "set" ? change.verdict : null;
      const was = target.verdict;
      const orthoId = target.ortho_id;
      // The reviewer's pending box correction, if they dragged the box before
      // deciding. It rides along with the verdict because the row that stores it
      // has a NOT NULL verdict — there is no such thing as a stored correction
      // without a decision (scripts/migrations/005-candidate-box-adjust.sql).
      // The verdict itself never changes the box, so it is both the optimistic
      // and the previous value for the rollback below.
      const box = adjustedBox(target);
      const updated = candidates.map((c) =>
        c.id === candidateId ? { ...c, verdict: next } : c,
      );
      setCandidates(updated);
      // Auto-advance on a verdict but NOT on a clear: deciding is what moves
      // the queue along, whereas clearing is a correction the reviewer is
      // presumably about to redo on the same box. Over the VISIBLE queue, so
      // "next unreviewed" never lands on a candidate that is hidden as already
      // labelled — recomputed from `updated` rather than read off `queue`,
      // which still holds the pre-verdict list in this render.
      if (next !== null) {
        const nextQueue = revealHidden ? updated : partitionQueue(updated, hutBoxes).visible;
        const advanceTo = nextUnreviewedId(nextQueue, candidateId);
        if (advanceTo) handleFocusCandidate(advanceTo);
      }
      try {
        if (next === null) {
          const shown = await candidateBackendRef.current.clearVerdict(candidateId);
          // Verdicts are shared on read and clearing only removes MY row, so
          // another reviewer's call may now be the current one. Show it rather
          // than a blank a reload would contradict — but only if the row still
          // shows this clear (restoreVerdict's rule), so a verdict pressed
          // while the DELETE was in flight is not overwritten.
          if (shown)
            setCandidates((cur) =>
              restoreVerdict(cur, orthoId, candidateId, { verdict: null, box }, shown),
            );
        } else
          await candidateBackendRef.current.setVerdict(candidateId, next, {
            box: box ?? undefined,
            // What the reviewer could see at the moment of THIS call, read now
            // rather than closed over — see labelsVisibleRef.
            labelsVisible: labelsVisibleRef.current,
          });
      } catch (e) {
        // Put back THIS row only, and only if it still shows what this write
        // put there. Restoring a whole pre-request snapshot would undo any
        // verdict the reviewer landed while the request was in flight; passing
        // `next` through additionally stops a failed write from clobbering a
        // NEWER decision on the same candidate (see restoreVerdict).
        setCandidates((cur) =>
          restoreVerdict(
            cur,
            orthoId,
            candidateId,
            { verdict: next, box },
            { verdict: was, box },
          ),
        );
        // Point the reviewer at the box the banner is about, as long as that
        // ortho's queue is still the one on screen — otherwise the message
        // refers to something they can't see.
        if (activeOrthoIdRef.current === orthoId) setSelectedCandidateId(candidateId);
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [candidates, hutBoxes, revealHidden, handleFocusCandidate],
  );

  // The reviewer's correction of a candidate's box (OrthoMap's corner and
  // centre handles, review mode only). It does NOT touch the `candidates` table
  // — that is the immutable record of what the model proposed, and a run's
  // precision is only measurable against the boxes it actually emitted — and it
  // obviously does not touch `huts`. It lands in the reviewer's own
  // candidate_reviews row, next to their verdict.
  //
  // Which means the write is only possible once a verdict exists (that column is
  // NOT NULL). So:
  //   - already decided -> re-send the SAME verdict with the new box, now, so
  //     the correction is not lost to a reload;
  //   - not decided yet -> keep it in local state and let handleVerdict carry it
  //     along with the decision that is presumably seconds away.
  const handleAdjustBox = useCallback(
    async (candidateId: string, x: number, y: number, w: number, h: number) => {
      const target = candidates.find((c) => c.id === candidateId);
      if (!target) return;
      const next: Box = { x, y, w, h };
      // A drag that ended where it started — including the degenerate nudge
      // OrthoMap re-commits as the original geometry. Nothing to persist, but
      // the array identity is bumped anyway so the redraw effect snaps the
      // rectangle and its handles back from wherever the pointer left them.
      if (sameBox(candidateBox(target), next)) {
        setCandidates((cur) => cur.slice());
        return;
      }
      const was = adjustedBox(target);
      const verdict = target.verdict;
      const orthoId = target.ortho_id;
      setCandidates((cur) =>
        cur.map((c) => (c.id === candidateId ? { ...c, ...boxColumns(next) } : c)),
      );
      if (verdict === null) return; // rides along with the next verdict
      try {
        // Re-sending the verdict re-records the flag too: this write is a fresh
        // statement of the reviewer's call, made under what is on screen now.
        await candidateBackendRef.current.setVerdict(candidateId, verdict, {
          box: next,
          labelsVisible: labelsVisibleRef.current,
        });
      } catch (e) {
        // Same one-row, still-shows-what-this-write-put-there rule the verdict
        // path uses: a later drag (or a later verdict) on the same candidate
        // must not be undone by this rejection.
        setCandidates((cur) =>
          restoreVerdict(
            cur,
            orthoId,
            candidateId,
            { verdict, box: next },
            { verdict, box: was },
          ),
        );
        if (activeOrthoIdRef.current === orthoId) setSelectedCandidateId(candidateId);
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [candidates],
  );

  // J / K and ] / [ — walk the queue by hand, without deciding anything. The
  // VISIBLE queue: stepping never stops on a candidate hidden as already
  // labelled, which is also what makes the list's "#n" positions match the
  // order the keys walk.
  const handleStepCandidate = useCallback(
    (delta: number) => {
      const next = stepCandidateId(queue, selectedCandidateId, delta);
      if (next && next !== selectedCandidateId) handleFocusCandidate(next);
    },
    [queue, selectedCandidateId, handleFocusCandidate],
  );

  // Orthos grouped by site, each site's visits sorted, for the explorer tree.
  // Sites are sorted alphabetically so the tree is stable across reloads.
  const sitesWithOrthos = useMemo(() => {
    const bySite = new Map<string, Ortho[]>();
    for (const o of orthos) {
      const arr = bySite.get(o.site);
      if (arr) arr.push(o);
      else bySite.set(o.site, [o]);
    }
    for (const arr of bySite.values()) {
      arr.sort((a, b) => a.visit.localeCompare(b.visit));
    }
    return Array.from(bySite.keys())
      .sort((a, b) => a.localeCompare(b))
      .map((site) => ({ site, orthos: bySite.get(site)! }));
  }, [orthos]);

  // Per-ortho hut counts for the sidebar rows. Seeded from the server-reported
  // hut_count on each ortho, then the active ortho's entry is overridden with
  // the live `huts` array length so a just-drawn or undone box shows up
  // immediately instead of waiting on a re-fetch.
  const hutCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of orthos) counts.set(o.id, o.hut_count ?? 0);
    if (activeOrtho) counts.set(activeOrtho.id, huts.length);
    return counts;
  }, [orthos, activeOrtho, huts.length]);

  const toggleSite = useCallback((site: string) => {
    setCollapsedSites((prev) => {
      const next = new Set(prev);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  }, []);

  const expandSite = useCallback((site: string) => {
    setCollapsedSites((prev) => {
      if (!prev.has(site)) return prev;
      const next = new Set(prev);
      next.delete(site);
      return next;
    });
  }, []);

  // Keep the active ortho's site expanded, e.g. right after load or a jump.
  useEffect(() => {
    if (activeOrtho) expandSite(activeOrtho.site);
  }, [activeOrtho, expandSite]);

  // Drop a new hut at the placed native-pixel geometry, optimistically, then
  // persist. A temp-id row renders immediately (and is auto-selected, same as
  // the server-backed flow, so the attribute panel opens right away); once
  // createHut resolves the temp row is swapped for the real one, carrying the
  // selection across the id change. On failure the temp row is removed so the
  // map never lies. w/h are null for a point hut, set for a box hut.
  //
  // The reviewModeRef guard on the first line is the convention every one of
  // the six hut-mutating handlers follows (place, edit box, confidence,
  // delete, undo, redo). Existing labels are never changed or removed by a
  // reviewer, and no new one is created either — so each handler refuses in
  // its own right rather than relying on being unreachable from a hidden UI.
  // The map gesture and the keymap are the first two locks; this is the last,
  // and the only one that still holds for an async continuation that resumes
  // after review mode has begun. src/no-hut-writes.test.ts checks all six.
  const handlePlace = useCallback(
    async (x: number, y: number, w: number | null, h: number | null) => {
      if (reviewModeRef.current) return;
      if (!activeOrtho) return;
      const tempId = `${TEMP_HUT_PREFIX}${crypto.randomUUID()}`;
      const tempHut: Hut = {
        id: tempId,
        ortho_id: activeOrtho.id,
        x,
        y,
        w,
        h,
        confidence: DEFAULT_CONFIDENCE,
        labeler_id: null,
        created_at: null,
      };
      setHuts((prev) => [...prev, tempHut]);
      setSelectedHutId(tempId);
      // Pushed at the optimistic moment under the temp id, same as the huts
      // array above; the entryId lets us find-and-fix it below regardless of
      // where it ends up in the stack.
      const entryId = crypto.randomUUID();
      setHistory((h) =>
        recordChange(h, { entryId, type: "create", hutId: tempId, snapshot: tempHut }),
      );
      try {
        const hut = await backendRef.current.createHut(activeOrtho.id, x, y, w, h);
        setHuts((cur) => cur.map((existing) => (existing.id === tempId ? hut : existing)));
        setSelectedHutId((cur) => (cur === tempId ? hut.id : cur));
        // Swap the temp id for the server id in the history entry too, so a
        // later undo targets the real row instead of the vanished temp one.
        setHistory((h) =>
          updateEntry(h, entryId, (e) => ({ ...e, hutId: hut.id, snapshot: hut }) as typeof e),
        );
      } catch (e) {
        setHuts((cur) => cur.filter((existing) => existing.id !== tempId));
        setSelectedHutId((cur) => (cur === tempId ? null : cur));
        setHistory((h) => dropEntry(h, entryId));
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [activeOrtho],
  );

  // Corner-handle resize of the selected box hut (OrthoMap's onEditBox),
  // optimistic-then-revert like handleDelete below.
  const handleEditBox = useCallback(
    async (id: string, x: number, y: number, w: number, h: number) => {
      if (reviewModeRef.current) return; // see handlePlace
      // Same temp-id guard as handleDelete below.
      if (isTempHutId(id)) return;
      const target = huts.find((hut) => hut.id === id);
      if (!target || target.w == null || target.h == null) return;
      const before = { x: target.x, y: target.y, w: target.w, h: target.h };
      const prev = huts;
      setHuts((cur) =>
        cur.map((hut) => (hut.id === id ? { ...hut, x, y, w, h } : hut)),
      );
      const entryId = crypto.randomUUID();
      setHistory((hist) =>
        recordChange(hist, { entryId, type: "box", hutId: id, before, after: { x, y, w, h } }),
      );
      try {
        await backendRef.current.updateHutBox(id, x, y, w, h);
      } catch (e) {
        setHuts(prev); // roll back
        setHistory((hist) => dropEntry(hist, entryId));
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [huts],
  );

  // C shortcut / panel toggle: flips the selected hut's certain/unsure flag,
  // optimistic-then-revert exactly like handleEditBox above. This only pushes
  // a "confidence" history entry for the toggle itself — a delete entry's
  // snapshot already carries whatever confidence the hut had at delete time
  // (it's just the full Hut), so the "recreate" branch below (undo-of-delete,
  // redo-of-create) passes that snapshotted confidence into createHut and the
  // flag survives the round trip instead of resetting to the server default.
  const handleToggleConfidence = useCallback(async () => {
    if (reviewModeRef.current) return; // see handlePlace
    // Same temp-id guard as handleEditBox above.
    if (!selectedHutId || isTempHutId(selectedHutId)) return;
    const target = huts.find((h) => h.id === selectedHutId);
    if (!target) return;
    const from = target.confidence;
    const to: Confidence = from === "certain" ? "unsure" : "certain";
    const prev = huts;
    const id = selectedHutId;
    setHuts((cur) => cur.map((h) => (h.id === id ? { ...h, confidence: to } : h)));
    const entryId = crypto.randomUUID();
    setHistory((h) => recordChange(h, { entryId, type: "confidence", hutId: id, from, to }));
    try {
      await backendRef.current.updateHutConfidence(id, to);
    } catch (e) {
      setHuts(prev); // roll back
      setHistory((h) => dropEntry(h, entryId));
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selectedHutId, huts]);

  const handleDelete = useCallback(async () => {
    if (reviewModeRef.current) return; // see handlePlace
    // Same temp-id guard as handleEditBox above — also avoids racing the
    // in-flight createHut, which would otherwise leave an orphaned server row
    // once the swap in handlePlace finds no temp row left to replace.
    if (!selectedHutId || isTempHutId(selectedHutId)) return;
    const target = huts.find((h) => h.id === selectedHutId);
    if (!target) return;
    const prev = huts;
    const id = selectedHutId;
    setHuts((cur) => cur.filter((h) => h.id !== id));
    setSelectedHutId(null);
    const entryId = crypto.randomUUID();
    setHistory((h) => recordChange(h, { entryId, type: "delete", hutId: id, snapshot: target }));
    try {
      await backendRef.current.deleteHut(id);
    } catch (e) {
      setHuts(prev); // roll back
      setHistory((h) => dropEntry(h, entryId));
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selectedHutId, huts]);

  // Apply one history entry's inverse (undo: `invertForUndo`, redo:
  // `invertForRedo`) to state + backend, optimistically. `recreate` always
  // yields a new server id (INSERT, not a restore-by-id), so on success we
  // remap every remaining entry in both stacks — and the selection — from
  // the old id to the new one. `settle` moves the entry to the opposite
  // stack; on failure the entry is simply left off both (already popped by
  // `take*`), matching the drop-on-failure convention the four handlers use.
  const handleUndo = useCallback(async () => {
    if (reviewModeRef.current) return; // see handlePlace — an undo is a hut write too
    const popped = takeUndo(history);
    if (!popped) return;
    const { entry, rest } = popped;
    // A create entry carries a temp id until its createHut round-trip
    // resolves (see handlePlace's updateEntry swap below) — same window
    // where handleEditBox/handleDelete/handleToggleConfidence refuse to touch
    // the hut. Leave the stack alone rather than popping an entry the
    // in-flight create is still about to claim.
    if (isTempHutId(entry.hutId)) return;
    setHistory(rest);
    const action = invertForUndo(entry);
    if (action.kind === "remove") {
      const prevHuts = huts;
      setHuts((cur) => cur.filter((h) => h.id !== action.hutId));
      setSelectedHutId((cur) => (cur === action.hutId ? null : cur));
      try {
        await backendRef.current.deleteHut(action.hutId);
        setHistory((h) => settleUndo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    } else if (action.kind === "recreate") {
      const oldId = action.snapshot.id;
      try {
        const newHut = await backendRef.current.createHut(
          action.snapshot.ortho_id,
          action.snapshot.x,
          action.snapshot.y,
          action.snapshot.w,
          action.snapshot.h,
          action.snapshot.confidence,
        );
        setHuts((cur) => [...cur, newHut]);
        setSelectedHutId((cur) => (cur === oldId ? newHut.id : cur));
        const remapped = remapEntry(entry, oldId, newHut.id);
        setHistory((h) => settleUndo(remapHistory(h, oldId, newHut.id), remapped));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } else if (action.kind === "setBox") {
      const prevHuts = huts;
      setHuts((cur) =>
        cur.map((hut) =>
          hut.id === action.hutId ? { ...hut, x: action.x, y: action.y, w: action.w, h: action.h } : hut,
        ),
      );
      try {
        await backendRef.current.updateHutBox(action.hutId, action.x, action.y, action.w, action.h);
        setHistory((h) => settleUndo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    } else {
      const prevHuts = huts;
      setHuts((cur) =>
        cur.map((hut) => (hut.id === action.hutId ? { ...hut, confidence: action.confidence } : hut)),
      );
      try {
        await backendRef.current.updateHutConfidence(action.hutId, action.confidence);
        setHistory((h) => settleUndo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [history, huts]);

  const handleRedo = useCallback(async () => {
    if (reviewModeRef.current) return; // see handlePlace — a redo is a hut write too
    const popped = takeRedo(history);
    if (!popped) return;
    const { entry, rest } = popped;
    // Same in-flight-create guard as handleUndo above.
    if (isTempHutId(entry.hutId)) return;
    setHistory(rest);
    const action = invertForRedo(entry);
    if (action.kind === "remove") {
      const prevHuts = huts;
      setHuts((cur) => cur.filter((h) => h.id !== action.hutId));
      setSelectedHutId((cur) => (cur === action.hutId ? null : cur));
      try {
        await backendRef.current.deleteHut(action.hutId);
        setHistory((h) => settleRedo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    } else if (action.kind === "recreate") {
      const oldId = action.snapshot.id;
      try {
        const newHut = await backendRef.current.createHut(
          action.snapshot.ortho_id,
          action.snapshot.x,
          action.snapshot.y,
          action.snapshot.w,
          action.snapshot.h,
          action.snapshot.confidence,
        );
        setHuts((cur) => [...cur, newHut]);
        setSelectedHutId((cur) => (cur === oldId ? newHut.id : cur));
        const remapped = remapEntry(entry, oldId, newHut.id);
        setHistory((h) => settleRedo(remapHistory(h, oldId, newHut.id), remapped));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } else if (action.kind === "setBox") {
      const prevHuts = huts;
      setHuts((cur) =>
        cur.map((hut) =>
          hut.id === action.hutId ? { ...hut, x: action.x, y: action.y, w: action.w, h: action.h } : hut,
        ),
      );
      try {
        await backendRef.current.updateHutBox(action.hutId, action.x, action.y, action.w, action.h);
        setHistory((h) => settleRedo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    } else {
      const prevHuts = huts;
      setHuts((cur) =>
        cur.map((hut) => (hut.id === action.hutId ? { ...hut, confidence: action.confidence } : hut)),
      );
      try {
        await backendRef.current.updateHutConfidence(action.hutId, action.confidence);
        setHistory((h) => settleRedo(h, entry));
      } catch (e) {
        setHuts(prevHuts);
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [history, huts]);

  // Downloads every label in the database as one JSON file, admin-only (the
  // Export button only renders for account.isAdmin — see the titlebar below).
  // Same bearer-token pattern as ApiHutBackend.call, but the response is a
  // file to save, not JSON to parse, so it can't reuse that helper directly.
  const handleExport = useCallback(async () => {
    if (!account) return;
    setExporting(true);
    try {
      const token = await account.getToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/export", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        let detail = `${res.status}`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) detail = body.error;
        } catch {
          // non-JSON error body; keep the status code
        }
        throw new Error(detail);
      }
      const disposition = res.headers.get("Content-Disposition");
      const filename =
        disposition?.match(/filename="([^"]+)"/)?.[1] ??
        `hutlabel-export-${new Date().toISOString().slice(0, 10)}.json`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  }, [account]);

  // Toggle the active ortho's done_at, admin-only (the button only renders
  // for account.isAdmin — see the titlebar below). Updates `orthos` (the
  // sidebar's source) and `activeOrtho` together from the one server
  // response, so both reflect the change immediately without a refetch.
  const handleToggleDone = useCallback(async () => {
    if (!activeOrtho) return;
    const nextDone = activeOrtho.done_at == null;
    setMarkingDone(true);
    try {
      const { done_at } = await backendRef.current.setOrthoDone(
        activeOrtho.id,
        nextDone,
      );
      setOrthos((cur) =>
        cur.map((o) => (o.id === activeOrtho.id ? { ...o, done_at } : o)),
      );
      setActiveOrtho((cur) => (cur ? { ...cur, done_at } : cur));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMarkingDone(false);
    }
  }, [activeOrtho]);

  // Dismissing the welcome card by any route (×, backdrop, Esc, or "Start
  // labeling") marks it seen so it never shows again in this browser.
  const dismissWelcome = useCallback(() => {
    setWelcomeOpen(false);
    markWelcomed();
  }, []);

  // "View shortcuts" on the welcome card: dismiss it and open the help modal
  // in the same gesture.
  const showShortcutsFromWelcome = useCallback(() => {
    dismissWelcome();
    setHelpOpen(true);
  }, [dismissWelcome]);

  // "Show welcome guide" link inside the help modal — the re-entry point
  // once the card has already been dismissed once.
  const reopenWelcome = useCallback(() => {
    setHelpOpen(false);
    setWelcomeOpen(true);
  }, []);

  // Global shortcuts: mode switches, per-hut attribute keys, ortho nav, reset
  // view, and the help modal. Space (hold-to-pan), Z (magnifier toggle) and
  // [ / ] (magnifier zoom) are bound inside OrthoMap instead — coordinate,
  // don't rebind. Depends on the state/handlers it reads, so it always closes
  // over the latest values; the listener itself is cheap to re-bind.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isEditableTarget(e.target)) return;
      if (welcomeOpen) {
        // The card owns the keyboard while it's open — same as the admin
        // panel below — but Esc still dismisses it, matching the backdrop
        // click and × button.
        if (e.key === "Escape") dismissWelcome();
        return;
      }
      if (adminPanelOpen) return; // the panel owns the keyboard (incl. its own Esc)
      if (helpOpen) {
        // The help modal owns the keyboard while it's open, same as the
        // welcome card above and the admin panel — otherwise Y / N / U land
        // verdicts on a candidate the reviewer can't even see behind it.
        if (e.key === "Escape") setHelpOpen(false);
        return;
      }
      if (reviewHelpOpen) {
        // Same rule for the review panel's "?" dialog — it owns the keyboard,
        // and Esc closes it. Checked after the global help so that, if both
        // were somehow open, the topmost-opened one still closes first.
        if (e.key === "Escape") setReviewHelpOpen(false);
        return;
      }

      // Which action a key means lives in src/keymap.ts, as a pure function.
      // That is what lets a test prove, over the whole keyboard, that review
      // mode can never resolve to a hut mutation — the guarantee this switch
      // would otherwise only assert by being read carefully.
      const { action, preventDefault } = resolveKey(e, {
        mode: reviewMode ? "review" : "label",
        hutSelected: selectedHutId !== null,
      });
      if (preventDefault) e.preventDefault();

      switch (action.kind) {
        case "none":
          return;
        case "undo":
          handleUndo();
          return;
        case "redo":
          handleRedo();
          return;
        case "escape":
          // An open help modal already consumed Esc above, so this is purely
          // "deselect whichever box the current mode has selected".
          if (reviewMode) setSelectedCandidateId(null);
          else setSelectedHutId(null);
          return;
        case "openHelp":
          setHelpOpen(true);
          return;
        case "toggleConfidence":
          handleToggleConfidence();
          return;
        case "deleteHut":
          handleDelete();
          return;
        case "verdict":
          if (selectedCandidateId) handleVerdict(selectedCandidateId, action.pressed);
          return;
        case "stepCandidate":
          handleStepCandidate(action.delta);
          return;
        case "toggleLabels":
          // Review mode only (see src/keymap.ts) — and a view switch, not a
          // write: it changes what is drawn and what the NEXT verdict records.
          setLabelsVisible((v) => !v);
          return;
        case "toggleHidden":
          // Review mode only, and it changes nothing but which candidates are
          // in the queue. `labels_visible` is untouched: what the reviewer
          // could SEE is still the L toggle, whatever H is set to.
          setRevealHidden((v) => !v);
          return;
        case "stepOrtho": {
          // preventDefault is deliberately not in the keymap here: whether the
          // step is possible at all depends on the ortho list, so it happens
          // only once the bounds check has passed.
          if (!activeOrtho || orthos.length === 0) return;
          const idx = orthos.findIndex((o) => o.id === activeOrtho.id);
          if (idx === -1) return;
          const nextIdx = idx + action.delta;
          if (nextIdx < 0 || nextIdx >= orthos.length) return;
          e.preventDefault();
          setActiveOrtho(orthos[nextIdx]);
          return;
        }
        case "resetView":
          setResetNonce((n) => n + 1);
          return;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    helpOpen,
    reviewHelpOpen,
    welcomeOpen,
    dismissWelcome,
    adminPanelOpen,
    selectedHutId,
    activeOrtho,
    orthos,
    handleDelete,
    handleToggleConfidence,
    handleUndo,
    handleRedo,
    reviewMode,
    selectedCandidateId,
    handleVerdict,
    handleStepCandidate,
  ]);

  // Which orthos offer review mode, and what the toggle's counter shows.
  const activeCandidateSummary =
    activeOrtho ? (candidateSummary.get(activeOrtho.id) ?? null) : null;

  return (
    <div className="app">
      <header className="titlebar">
        <div className="brand">
          <HutMark className="brand-mark" />
          <span className="brand-name">HutLabel</span>
        </div>
        {activeOrtho && (
          <span className="title-info">
            {activeOrtho.site} <span className="sep">·</span> Visit {activeOrtho.visit}
          </span>
        )}
        <div className="title-actions">
          <button
            type="button"
            className="key-btn"
            onClick={handleUndo}
            disabled={reviewMode || history.undoStack.length === 0}
            title="Undo (⌘Z)"
            aria-label="Undo"
          >
            <kbd className="key-cap">⌘Z</kbd>
            <span>Undo</span>
          </button>
          <button
            type="button"
            className="key-btn"
            onClick={handleRedo}
            disabled={reviewMode || history.redoStack.length === 0}
            title="Redo (⌘⇧Z)"
            aria-label="Redo"
          >
            <kbd className="key-cap">⌘⇧Z</kbd>
            <span>Redo</span>
          </button>
          <span className="title-divider" aria-hidden="true" />
          {/* Only offered for an ortho the pipeline actually proposed boxes
              for, so the control never appears on the 30-odd orthos that have
              none — but ALWAYS while review mode is on, or arrowing onto an
              empty ortho would hide the only way back out. */}
          {(reviewMode || (activeCandidateSummary?.candidate_count ?? 0) > 0) && (
            <button
              type="button"
              className="key-btn"
              onClick={reviewMode ? exitReviewMode : enterReviewMode}
              aria-pressed={reviewMode}
              title={
                reviewMode
                  ? "Leave review mode and go back to labeling"
                  : // The count is the whole proposed batch: whether a candidate
                    // sits on an existing label is worked out in the browser,
                    // from huts the queue itself hasn't fetched yet, so this
                    // number cannot subtract them. The rail's counter, once
                    // inside, is the visible queue.
                    "Review the machine candidates proposed on this ortho " +
                    "(L hides the existing labels, H reveals candidates that sit on one)"
              }
            >
              <span>
                {reviewMode
                  ? "Exit review"
                  : `Review candidates (${activeCandidateSummary?.reviewed_count ?? 0}/${activeCandidateSummary?.candidate_count ?? 0})`}
              </span>
            </button>
          )}
          <button
            type="button"
            className="key-btn"
            onClick={() => setHelpOpen(true)}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <kbd className="key-cap">?</kbd>
            <span>Help</span>
          </button>
          {account && (
            <>
              <span className="title-divider" aria-hidden="true" />
              <span className="title-account">
                <span className="title-account-email" title={account.email}>
                  {account.email}
                </span>
                {account.isAdmin && (
                  <>
                    <button
                      type="button"
                      className="key-btn"
                      onClick={handleExport}
                      disabled={exporting}
                      title="Export all labels as JSON"
                    >
                      <span>{exporting ? "Exporting…" : "Export"}</span>
                    </button>
                    <button
                      type="button"
                      className="key-btn"
                      onClick={() => setAdminPanelOpen(true)}
                      title="Manage users"
                    >
                      <span>Admin</span>
                    </button>
                    {activeOrtho && (
                      <button
                        type="button"
                        className="key-btn"
                        onClick={handleToggleDone}
                        disabled={markingDone}
                        title={
                          activeOrtho.done_at == null
                            ? "Mark this ortho done"
                            : "Reopen this ortho"
                        }
                      >
                        <span>
                          {activeOrtho.done_at == null ? "Mark done" : "Reopen"}
                        </span>
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="key-btn"
                  onClick={account.signOut}
                  title="Sign out of HutLabel"
                >
                  <span>Sign out</span>
                </button>
              </span>
            </>
          )}
        </div>
      </header>

      <aside className="folder-sidebar">
        <div className="folder-header">
          <span className="folder-title">Sites</span>
          <span className="folder-meta">
            <span className="mono">{orthos.length}</span> ortho
            {orthos.length === 1 ? "" : "s"} ·{" "}
            <span className="mono">{sitesWithOrthos.length}</span> site
            {sitesWithOrthos.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="tree">
          {sitesWithOrthos.map(({ site, orthos: siteOrthos }) => {
            const collapsed = collapsedSites.has(site);
            return (
              <div className={`folder ${collapsed ? "" : "open"}`} key={site}>
                <button
                  type="button"
                  className="folder-row"
                  onClick={() => toggleSite(site)}
                  aria-expanded={!collapsed}
                  title={site}
                >
                  <ChevronIcon className="chev" />
                  <SiteIcon className="folder-icon" />
                  <span className="folder-name">{site}</span>
                </button>
                {!collapsed && (
                  <div className="folder-children">
                    {siteOrthos.map((o) => {
                      const isActive = activeOrtho?.id === o.id;
                      const hutCount = hutCounts.get(o.id) ?? 0;
                      const hutLabel = `${hutCount} hut${hutCount === 1 ? "" : "s"}`;
                      const statusLabel = doneStatusLabel(o.done_at, hutCount);
                      const isDone = o.done_at != null;
                      // The hut counts are part of what a blind review
                      // withholds — "0" or "Done — no huts found" next to an
                      // ortho tells the reviewer the answer before they look.
                      // The count, the derived status and the row title all go
                      // blank while review mode is on. The done tick stays: an
                      // admin set it, and it says nothing about how many huts.
                      const countText = reviewMode ? "–" : `${hutCount}`;
                      const rowTitle = reviewMode
                        ? `${o.site} · Visit ${o.visit}`
                        : `${o.site} · Visit ${o.visit} — ${hutLabel} · ${statusLabel}`;
                      const countAria = reviewMode
                        ? "Hut count hidden during review"
                        : `${hutLabel} · ${statusLabel}`;
                      return (
                        <button
                          type="button"
                          key={o.id}
                          className={"image-item" + (isActive ? " active" : "")}
                          onClick={() => setActiveOrtho(o)}
                          aria-current={isActive ? "true" : undefined}
                          title={rowTitle}
                        >
                          <VisitIcon className="img-icon" />
                          <span className="image-item-name">Visit {o.visit}</span>
                          {isDone && (
                            <CheckIcon className="image-item-done" />
                          )}
                          <span
                            className={
                              "image-item-count mono" +
                              (!reviewMode && hutCount === 0 ? " zero" : "")
                            }
                            aria-label={countAria}
                          >
                            {countText}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {orthos.length === 0 && !error && (
            <p className="sb-empty">Loading orthos…</p>
          )}
        </div>
      </aside>

      <main className="stage">
        {error && (
          <div className="banner error" role="alert">
            {error}
            <button className="banner-x" onClick={() => setError(null)}>
              ×
            </button>
          </div>
        )}
        {activeOrtho ? (
          <OrthoMap
            key={activeOrtho.id}
            ortho={activeOrtho}
            huts={huts}
            selectedHutId={selectedHutId}
            onPlace={handlePlace}
            onSelectHut={setSelectedHutId}
            onEditBox={handleEditBox}
            magnifierSlotEl={zoomSlotEl}
            resetSignal={resetNonce}
            focusRequest={focusRequest}
            candidates={queue}
            reviewMode={reviewMode}
            showLabels={labelsVisible}
            selectedCandidateId={selectedCandidateId}
            onSelectCandidate={setSelectedCandidateId}
            onAdjustCandidateBox={handleAdjustBox}
          />
        ) : (
          <div className="stage-empty">
            {error ? "Could not load orthos." : "No ortho selected."}
          </div>
        )}
      </main>

      {/* One rail, two modes. Both panels render the same `zoomSlot` element at
          the top, so the magnifier portal lands in the same place whichever is
          mounted (OrthoMap rebuilds it when the slot node changes). */}
      {reviewMode ? (
        <CandidatePanel
          candidates={queue}
          hiddenCount={hiddenCandidates.length}
          revealHidden={revealHidden}
          batch={candidates[0]?.batch ?? null}
          selectedCandidateId={selectedCandidateId}
          onSetVerdict={(verdict) =>
            selectedCandidateId && handleVerdict(selectedCandidateId, verdict)
          }
          onClearVerdict={() =>
            selectedCandidateId && handleVerdict(selectedCandidateId, "clear")
          }
          onFocusCandidate={handleFocusCandidate}
          onStepCandidate={handleStepCandidate}
          labelsVisible={labelsVisible}
          helpOpen={reviewHelpOpen}
          onOpenHelp={() => setReviewHelpOpen(true)}
          onCloseHelp={() => setReviewHelpOpen(false)}
          zoomSlot={<div className="zoom-slot" ref={setZoomSlotEl} />}
        />
      ) : (
        <AttributePanel
          hut={selectedHut}
          huts={huts}
          selectedHutId={selectedHutId}
          onToggleConfidence={handleToggleConfidence}
          onDelete={handleDelete}
          onFocusHut={handleFocusHut}
          zoomSlot={<div className="zoom-slot" ref={setZoomSlotEl} />}
        />
      )}

      {helpOpen && (
        <KeyboardHelp onClose={() => setHelpOpen(false)} onShowWelcome={reopenWelcome} />
      )}
      {welcomeOpen && (
        <WelcomeCard onDismiss={dismissWelcome} onShowShortcuts={showShortcutsFromWelcome} />
      )}
      {adminPanelOpen && account && (
        <AdminPanel account={account} onClose={() => setAdminPanelOpen(false)} />
      )}
    </div>
  );
}
