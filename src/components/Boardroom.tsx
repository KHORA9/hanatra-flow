import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import "./boardroom.css";
import { answerLabel, loadPicture, newsLine, nextLine, sinceLastHere, type Slide, type Verdict } from "@/lib/boardroom";
import { hasWindows } from "@/lib/project-windows";
import { OPENING, useBoardroomStore, type Unprepared } from "@/stores/boardroom-store";
import { alertVerb, useRadarStore } from "@/stores/radar-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { prefersReducedMotion } from "@/lib/motion";
import { atmosphereVideoActive } from "@/lib/workspace-atmosphere";

/** Time to read "Accepted. Sent to …" before the next agent steps up. */
const MOVE_ON_MS = 1500;
const HISTORY_ROWS = 6;

type Act = (verdict: Verdict, text: string) => void;

/** Object URL and natural shape of a slide picture; null while loading or broken. */
function usePicture(id: string, name?: string) {
  const [pic, setPic] = useState<{ url: string; ratio: number } | null>(null);
  useEffect(() => {
    if (!name) return;
    let gone = false;
    let url = "";
    loadPicture(id, name)
      .then((u) => {
        url = u;
        const img = new Image();
        img.onload = () => {
          if (!gone) setPic({ url, ratio: img.naturalWidth / img.naturalHeight || 16 / 9 });
        };
        img.src = u;
        if (gone) URL.revokeObjectURL(u);
      })
      .catch((err) => console.warn("[flow] slide picture failed", err));
    return () => {
      gone = true;
      setPic(null);
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, name]);
  return pic;
}

const bg = (url?: string): CSSProperties | undefined => (url ? { backgroundImage: `url("${url}")` } : undefined);

function Drift({ id, name }: { id: string; name: string }) {
  return <span className="br-drift" style={bg(usePicture(id, name)?.url)} />;
}

/** The picture's own light falls on the room. */
function Glow({ id, name }: { id: string; name: string }) {
  const pic = usePicture(id, name);
  return pic && <div className="br-glow" style={bg(pic.url)} />;
}

function Picture({ slide }: { slide: Slide }) {
  const after = usePicture(slide.id, slide.picture);
  const before = usePicture(slide.id, slide.before);
  const ratio = after?.ratio ?? 16 / 9;
  const shape = `br-pic${ratio > 2 ? " wide" : ""}`;
  if (after && before) {
    return <BeforeAfter className={shape} ratio={ratio} before={before.url} after={after.url} />;
  }
  return (
    <div className={shape} style={{ aspectRatio: ratio }}>
      <span className="br-drift" style={bg(after?.url)} />
    </div>
  );
}

function BeforeAfter({ className, ratio, before, after }: { className: string; ratio: number; before: string; after: string }) {
  // Opens on "before", then sweeps across by itself once.
  const [x, setX] = useState(100);
  const [auto, setAuto] = useState(false);
  const held = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      if (held.current) return;
      setAuto(!prefersReducedMotion());
      setX(30);
    }, 60);
    return () => clearTimeout(t);
  }, []);
  const set = (v: number) => {
    held.current = true;
    setAuto(false);
    setX(Math.max(0, Math.min(100, v)));
  };
  const follow = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    set(((e.clientX - r.left) / r.width) * 100);
  };
  return (
    <div
      className={`${className} br-ba${auto ? " auto" : ""}`}
      style={{ aspectRatio: ratio, "--x": `${x}%` } as CSSProperties}
      tabIndex={0}
      role="slider"
      aria-label="Compare before and after"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(x)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        follow(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) follow(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") set(x - 5);
        if (e.key === "ArrowRight") set(x + 5);
      }}
    >
      <div style={bg(after)} />
      <div className="bf" style={bg(before)} />
      <div className="ln" />
      <span className="l">Before</span>
      <span className="r">After</span>
    </div>
  );
}

function Checked({ slide }: { slide: Slide }) {
  const { state, by, note } = slide.checked;
  if (state === "yes") return <><strong>Yes,</strong> by {by}.{note && ` ${note}`}</>;
  if (state === "partly") return <><strong>Partly.</strong> {note}</>;
  return <><strong>No.</strong> {note ?? "Only the agent itself has vouched for it."}</>;
}

function DoneBody({ slide }: { slide: Slide }) {
  return (
    <div className={`br-body${slide.picture ? "" : " nopic"}`}>
      {slide.picture && <Picture slide={slide} />}
      <div className="br-text">
        <h2>{slide.title}</h2>
        {slide.points.length > 0 && <ul>{slide.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
        <dl className="br-proof">
          <dt>Checked</dt>
          <dd><Checked slide={slide} /></dd>
          {slide.risk && <><dt>Risk</dt><dd>{slide.risk}</dd></>}
          {slide.next && <><dt>Next</dt><dd>{slide.next}</dd></>}
        </dl>
      </div>
    </div>
  );
}

function DecisionBody({ slide, busy, act }: { slide: Slide; busy: boolean; act: Act }) {
  const picked = slide.answer?.verdict === "choose" ? slide.answer.text : null;
  return (
    <>
      <h2>{slide.title}</h2>
      <div className={`br-opts${slide.answer ? " done" : ""}`} style={{ gridTemplateColumns: `repeat(${slide.options.length}, 1fr)` }}>
        {slide.options.map((o) => (
          <button
            key={o.name}
            type="button"
            className={`br-opt${o.picture ? "" : " plain"}${o.recommended ? " rec" : ""}${picked === o.name ? " picked" : ""}`}
            disabled={busy || !!slide.answer}
            onClick={() => act("choose", o.name)}
          >
            {o.recommended && <span className="tag">Recommended</span>}
            {o.picture && <Drift id={slide.id} name={o.picture} />}
            <span className="cap">
              <span className="n">{o.name}</span>
              <span className="d">{o.detail}</span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function Answers({
  slide,
  busy,
  said,
  asking,
  setAsking,
  act,
  later,
}: {
  slide: Slide;
  busy: boolean;
  said: string;
  asking: boolean;
  setAsking: (on: boolean) => void;
  act: Act;
  later: () => void;
}) {
  const [line, setLine] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const decision = slide.kind === "decision";
  useEffect(() => {
    if (asking) input.current?.focus();
  }, [asking]);

  if (said || slide.answer) {
    return <div className="br-answers"><span className="br-sent" role="status">{said || answerLabel(slide)}</span></div>;
  }
  if (asking) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      if (line.trim()) act("rework", line.trim());
      else input.current?.focus();
    };
    const ask = decision ? "What would you prefer?" : "What should change?";
    return (
      <div className="br-answers">
        <form className="br-rework" onSubmit={submit}>
          <input
            ref={input}
            value={line}
            onChange={(e) => setLine(e.target.value)}
            aria-label={ask}
            placeholder={`${ask} One line is enough.`}
            maxLength={400}
          />
          <button className="br-btn pri" disabled={busy}>Send</button>
          <button type="button" className="br-btn" onClick={() => setAsking(false)}>Cancel</button>
        </form>
      </div>
    );
  }
  return (
    <div className="br-answers">
      {!decision && <button type="button" className="br-btn pri" disabled={busy} onClick={() => act("accept", "")}>Accept</button>}
      <button type="button" className="br-btn" disabled={busy} onClick={() => setAsking(true)}>
        {decision ? "Something else…" : "Rework…"}
      </button>
      <button type="button" className="br-btn" disabled={busy} onClick={later}>Later</button>
    </div>
  );
}

function Bar({ name, why, children }: { name: string; why: string; children: ReactNode }) {
  return (
    <div className="br-bar">
      <span className="br-node" aria-hidden><b /><i /></span>
      <span className="who">{name}</span>
      <span className="why">{why}</span>
      <span className="right">{children}</span>
    </div>
  );
}

function UnpreparedBody({ item, later }: { item: Unprepared; later: () => void }) {
  const openTerminal = useBoardroomStore((s) => s.openTerminal);
  return (
    <>
      <div className="br-body nopic">
        <div className="br-text">
          <h2>{item.name} {alertVerb(item.state)}</h2>
          <ul><li>It has not prepared a slide, so there is nothing to judge here.</li></ul>
        </div>
      </div>
      <div className="br-answers">
        <button type="button" className="br-btn pri" onClick={() => openTerminal(item.panelId)}>Go to its window</button>
        <button type="button" className="br-btn" onClick={later}>Later</button>
      </div>
    </>
  );
}

function Opening({ start, close }: { start: () => void; close: () => void }) {
  const { slides, projects, since, order, reopen } = useBoardroomStore();
  const news = sinceLastHere(slides, projects, since);
  return (
    <>
      <div className="br-bar">
        <h2>Since you were last here</h2>
        <span className="right"><button type="button" onClick={close}>Close</button></span>
      </div>
      <div className="br-last" style={{ gridTemplateColumns: `repeat(${news.length}, 1fr)` }}>
        {news.map((n) => {
          const next = nextLine(n);
          return (
            <article key={n.project.name} className="br-proj">
              <div className="p">{n.picture?.picture && <Drift id={n.picture.id} name={n.picture.picture} />}</div>
              <div className="t">
                <b>{n.project.name}</b>
                <span>{newsLine(n)}</span>
                {next && <span className="nx"><span>Next:</span> {next}</span>}
                <button type="button" onClick={() => reopen(n.project)}>
                  {hasWindows(n.project) ? "Reopen its windows" : "Open a Claude window there"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
      <div className="br-answers">
        <button type="button" className="br-btn pri" onClick={order.length ? start : close}>
          {order.length ? `Start: ${order.length} to present` : "Back to work"}
        </button>
      </div>
    </>
  );
}

function Recap({ close }: { close: () => void }) {
  const { slides, order, unprepared } = useBoardroomStore();
  const sitting = order.flatMap((id) => slides.find((s) => s.id === id) ?? []);
  const waiting = sitting.filter((s) => !s.answer).length + unprepared.length;
  const history = slides.filter((s) => s.answer).sort((a, b) => b.answer!.at - a.answer!.at).slice(0, HISTORY_ROWS);
  const rows = sitting.length > 0 ? sitting : history;
  const title =
    waiting > 0
      ? `${waiting} still ${waiting === 1 ? "waits" : "wait"} for you`
      : sitting.length > 0
        ? "Everyone has their answer"
        : "Nobody is waiting for you";
  return (
    <div className="br-recap">
      <h2>{title}</h2>
      <table>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>{s.project}</td>
              {sitting.length === 0 && <td>{s.title}</td>}
              <td>
                {answerLabel(s)}
                {s.answer && !s.received && !s.listening && <small>Kept. The agent is not listening right now.</small>}
              </td>
            </tr>
          ))}
          {unprepared.map((u) => (
            <tr key={u.id}><td>{u.name}</td><td>Waiting in its window</td></tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="br-btn pri" onClick={close}>Back to work</button>
    </div>
  );
}

function teamState(s: Slide, radar: string | undefined): [cls: string, says: string] {
  if (!s.answer) return ["waiting", "waiting for you"];
  if (!s.received) return s.listening ? ["", "getting your answer"] : ["", "not listening, answer kept"];
  return radar === "working" ? ["working", "working"] : ["", "has your answer"];
}

function Team({ onUndo }: { onUndo: () => void }) {
  const { slides, order, lastAnswered } = useBoardroomStore();
  const entries = useRadarStore((s) => s.entries);
  const panels = useWorkspaceStore((s) => s.panels);
  // One line per project: whatever it needs from the director comes first.
  const byProject = new Map<string, Slide>();
  for (const s of order.flatMap((id) => slides.find((x) => x.id === id) ?? [])) {
    const prev = byProject.get(s.project);
    if (!prev || (prev.answer && !s.answer)) byProject.set(s.project, s);
  }
  const shown = new Set([...byProject.values()].map((s) => s.panel));
  const busy = panels.filter((p) => p.meta?.cmd && !shown.has(p.id) && entries[p.id]?.state === "working");
  const last = slides.find((s) => s.id === lastAnswered);
  return (
    <div className="br-team" aria-live="polite">
      {[...byProject.values()].map((s) => {
        const [cls, says] = teamState(s, s.panel && entries[s.panel]?.state);
        return <span key={s.project} className={cls}><i /><em>{s.project}</em>{says}</span>;
      })}
      {busy.map((p) => <span key={p.id} className="working"><i /><em>{p.title}</em>working</span>)}
      {last?.answer && !last.received && <button type="button" onClick={onUndo}>Undo last answer</button>}
    </div>
  );
}

export function Boardroom() {
  const { slides, order, unprepared, current, close, go, goNext, putAside, answer, undo } = useBoardroomStore();
  const videoOn = useWorkspaceStore((s) => atmosphereVideoActive(s.atmosphere));
  const dialog = useRef<HTMLDialogElement>(null);
  const moveOn = useRef(0);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const still = prefersReducedMotion();

  // A modal dialog: the desk behind it takes no keys or clicks while it is up.
  useEffect(() => {
    const el = dialog.current;
    const before = document.activeElement as HTMLElement | null;
    if (el && !el.open) el.showModal();
    el?.focus();
    return () => {
      clearTimeout(moveOn.current);
      // Keys go to the window in front, which may have changed on stage.
      const front = useWorkspaceStore.getState().activePanelId;
      const panel = document.querySelector(`[data-panel-id="${front}"]`);
      const term = panel?.querySelector<HTMLElement>(".xterm-helper-textarea");
      const back = !panel || panel.contains(before) ? before : null;
      (term ?? back)?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    setSaid("");
    setAsking(false);
    setBusy(false);
    setProblem("");
  }, [current]);

  const step = (id: string | null) => {
    clearTimeout(moveOn.current);
    go(id);
  };
  const thenNext = (id: string) => {
    clearTimeout(moveOn.current);
    moveOn.current = window.setTimeout(() => goNext(id), MOVE_ON_MS);
  };

  const slide = slides.find((s) => s.id === current);
  const plain = unprepared.find((u) => u.id === current);
  const at = current ? order.indexOf(current) : -1;
  const nextId = at >= 0 ? order[at + 1] : undefined;
  const nextName = slides.find((s) => s.id === nextId)?.project ?? unprepared.find((u) => u.id === nextId)?.name;

  const act: Act = async (verdict, text) => {
    if (!slide || busy) return;
    setBusy(true);
    setProblem("");
    try {
      await answer(slide.id, verdict, text);
      // Moved on or closed while it was being saved: leave the new slide alone.
      if (useBoardroomStore.getState().current !== slide.id || !useWorkspaceStore.getState().boardroomOpen) return;
      const what = verdict === "accept" ? "Accepted" : verdict === "choose" ? text : "Noted";
      setSaid(
        slide.listening
          ? `${what}. ${slide.project} gets it in a few seconds`
          : `${what}. Kept: ${slide.project} is not listening right now`
      );
      thenNext(slide.id);
    } catch (err) {
      // The typed line stays in the box so it can be sent again.
      setBusy(false);
      setProblem(String(err));
    }
  };

  const aside = (id: string) => {
    putAside(id);
    setSaid("Kept for later");
    thenNext(id);
  };

  const onUndo = async () => {
    clearTimeout(moveOn.current);
    try {
      if (await undo()) {
        setSaid("");
        setBusy(false);
        setAsking(false);
      } else setProblem("That answer can no longer be undone.");
    } catch (err) {
      setProblem(String(err));
    }
  };

  const glow = slide?.picture ?? slide?.options.find((o) => o.picture)?.picture;
  const tools = (
    <>
      <span>{at + 1} of {order.length}</span>
      {nextId && <button type="button" onClick={() => step(nextId)}>Next: {nextName} ›</button>}
      <button type="button" onClick={close}>Close</button>
    </>
  );

  return (
    <motion.dialog
      ref={dialog}
      tabIndex={-1}
      className={`boardroom${videoOn ? " over-video" : ""}`}
      aria-label="Boardroom"
      data-flow-overlay="boardroom"
      initial={still ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: still ? 0.01 : 0.45 }}
      onCancel={(e) => {
        e.preventDefault();
        if (asking) setAsking(false);
        else close();
      }}
    >
      {slide && glow && <Glow key={slide.id} id={slide.id} name={glow} />}
      <div className="br-band t" /><div className="br-band b" />
      <AnimatePresence initial={false}>
        <motion.section
          key={current ?? "recap"}
          className="br-slide"
          initial={still ? false : { opacity: 0, x: 60, scale: 0.985 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, pointerEvents: "none", ...(still ? {} : { x: -60, scale: 0.985 }) }}
          transition={{ duration: still ? 0.01 : 0.8, ease: [0.2, 0.7, 0.2, 1] }}
        >
          {current === OPENING ? (
            <Opening start={() => goNext(OPENING)} close={close} />
          ) : slide ? (
            <>
              <Bar name={slide.project} why={slide.kind === "decision" ? "needs your decision" : "has finished"}>{tools}</Bar>
              {slide.kind === "decision" ? <DecisionBody slide={slide} busy={busy} act={act} /> : <DoneBody slide={slide} />}
              {problem && <p className="br-problem" role="alert">{problem}</p>}
              <Answers slide={slide} busy={busy} said={said} asking={asking} setAsking={setAsking} act={act} later={() => aside(slide.id)} />
            </>
          ) : plain ? (
            <>
              <Bar name={plain.name} why={alertVerb(plain.state)}>{tools}</Bar>
              <UnpreparedBody item={plain} later={() => { putAside(plain.id); goNext(plain.id); }} />
            </>
          ) : (
            <>
              <Recap close={close} />
              {problem && <p className="br-problem" role="alert">{problem}</p>}
            </>
          )}
        </motion.section>
      </AnimatePresence>
      <Team onUndo={onUndo} />
      <div className="grain" aria-hidden />
    </motion.dialog>
  );
}
