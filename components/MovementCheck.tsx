"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ANSWERS,
  AREAS,
  AREA_FRAME,
  AREA_BY_ID,
  areaForPart,
  fillSide,
  ONSETS,
  type Onset,
  summarizeCheck,
  type Answer,
  type AreaId,
  type CamView,
  type CheckResult,
} from "@/lib/movementCheck";
import { poseFromAngles, relaxed, type Pose } from "@/lib/mannequin/rig";
import { FULL_BODY, type Framing, type MoveOpts } from "./Mannequin3D";
import { PAIN_TYPES, intensityColor, uid, type Movement } from "@/lib/types";

export type CheckApi = {
  playMove: (frames: Pose[], speed?: number, opts?: MoveOpts) => void;
  stopMove: () => void;
  showPose: (p: Pose) => void;
  setFocus: (parts: string[], tone?: "select" | "pain") => void;
  setTapHandler: (fn: ((part: string, front: boolean) => void) | null) => void;
  setView: (v: CamView) => void;
  setFraming: (f: Framing) => void;
  snapshot: () => string;
};

type Phase = "area" | "side" | "spot" | "onset" | "test" | "follow" | "mechanical" | "feel" | "summary";

type Props = {
  /** Visible and driving the mannequin. */
  active?: boolean;
  api: () => CheckApi | null;
  ready: boolean;
  onSave: (m: Movement) => void;
  onAssess: () => void;
  /** Start straight at the tests for this area/side/spot (a re-check). */
  preset?: CheckResult | null;
  onPresetUsed?: () => void;
  /** Earlier saved checks, for "compared with last time". */
  history?: Movement[];
};

const RANK: Record<Answer, number> = { none: 0, hurts: 1, severe: 2, cant: 3 };

// A friendly hello: the mannequin waves when you first arrive.
const WAVE = [
  { ...relaxed, shoulderR: [0, 0, -150], elbowR: [-60, 0, 0] },
  { ...relaxed, shoulderR: [0, 0, -138], elbowR: [-18, 0, 0] },
] as const;

const partsFor = (area: AreaId, side: "L" | "R" | null) => {
  const a = AREA_BY_ID[area];
  if (!a.sided) return a.parts;
  const sides = side ? [side] : ["L", "R"];
  return a.parts.flatMap((p) => sides.map((s) => `${p}${s}`));
};

export default function MovementCheck({ active = true, api, ready, onSave, onAssess, preset, onPresetUsed, history = [] }: Props) {
  const [phase, setPhase] = useState<Phase>("area");
  const [area, setArea] = useState<AreaId | null>(null);
  const [side, setSide] = useState<"L" | "R" | null>(null);
  const [spot, setSpot] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [follow, setFollow] = useState<Record<string, string>>({});
  const [mechanical, setMechanical] = useState<boolean | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [onset, setOnset] = useState<Onset | null>(null);
  const [showAreas, setShowAreas] = useState(false);

  const waved = useRef(false);
  const startedAt = useRef(Date.now());

  useEffect(() => {
    if (!preset) return;
    setArea(preset.area);
    setSide(preset.side);
    setSpot(preset.spot);
    setAnswers({});
    setFollow({});
    setMechanical(null);
    setTypes([]);
    setIdx(0);
    setSaved(false);
    setOnset(preset.onset ?? null);
    startedAt.current = Date.now();
    setPhase(preset.onset ? "test" : "onset");
    onPresetUsed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset]);

  const A = area ? AREA_BY_ID[area] : null;
  const previous = useMemo(
    () =>
      area
        ? [...history]
            .reverse()
            .find((m) => m.check && m.check.area === area && m.check.side === side && m.createdAt < startedAt.current) ?? null
        : null,
    [history, area, side]
  );
  const test = A ? A.tests[idx] : null;
  const result: CheckResult | null =
    area && spot ? { area, side, spot, onset, answers, follow, mechanical, types } : null;
  const summary = useMemo(() => (result ? summarizeCheck(result) : null), [result]);

  const chooseArea = (id: AreaId, s: "L" | "R" | null) => {
    setArea(id);
    setAnswers({});
    setFollow({});
    setIdx(0);
    setSpot(null);
    setSaved(false);
    const sided = AREA_BY_ID[id].sided;
    setSide(sided ? s : null);
    setPhase(sided && !s ? "side" : "spot");
  };

  // Drive the mannequin for each step of the conversation.
  useEffect(() => {
    const m = api();
    if (!m || !ready || !active) return;
    if (phase === "area") {
      m.stopMove();
      m.setFocus([]);
      m.setFraming(FULL_BODY);
      m.setView("angle");
      if (!waved.current) {
        waved.current = true;
        const frames = [WAVE[0], WAVE[1], WAVE[0], WAVE[1], WAVE[0]].map((f) => poseFromAngles(f as never, "R"));
        m.playMove(frames, 0.32, { once: true, hold: 0.15 });
      }
      m.setTapHandler((part, front) => {
        const r = areaForPart(part, front);
        chooseArea(r.area, r.side);
      });
      return () => m.setTapHandler(null);
    }
    m.setTapHandler(null);
    if (!A) return;
    m.setFraming(phase === "summary" ? FULL_BODY : AREA_FRAME[A.id]);
    if (phase === "side" || phase === "spot" || phase === "onset") {
      m.stopMove();
      m.setFocus(partsFor(A.id, side));
      m.setView(A.id === "lowBack" || A.id === "upperBack" ? "back" : "angle");
    } else if ((phase === "test" || phase === "follow") && test) {
      m.setFocus(partsFor(A.id, side));
      m.setView(test.view);
      if (test.keyframes) m.playMove(test.keyframes.map((k) => poseFromAngles(k, side ?? "R")), test.speed ?? 1.1);
      else m.stopMove();
    } else if (phase === "mechanical" || phase === "feel") {
      m.stopMove();
      m.setFocus(partsFor(A.id, side));
    } else if (phase === "summary" && summary) {
      const worst = summary.painful.find((t) => answers[t.id] === "severe" || answers[t.id] === "cant") ?? summary.painful[0];
      if (worst?.keyframes) m.showPose(poseFromAngles(worst.keyframes[worst.keyframes.length - 1], side ?? "R"));
      else m.stopMove();
      m.setFocus(partsFor(A.id, side), "pain");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, idx, area, side, ready, active]);

  useEffect(() => () => api()?.setTapHandler(null), [api]);

  // Each new question: bring the mannequin, the question and the answers
  // back into the designed layout, wherever the page was scrolled to.
  useEffect(() => {
    if (!active || phase === "area") return;
    document.querySelector(".m-sheet")?.scrollTo({ top: 0, behavior: "smooth" });
  }, [phase, idx, active]);

  const nextTest = () => {
    if (!A) return;
    if (idx + 1 < A.tests.length) {
      setIdx(idx + 1);
      setPhase("test");
    } else setPhase("mechanical");
  };

  const answer = (a: Answer) => {
    if (!test) return;
    setAnswers((p) => ({ ...p, [test.id]: a }));
    if ((a === "hurts" || a === "severe") && test.followUp) setPhase("follow");
    else nextTest();
  };

  const back = () => {
    if (phase === "side" || (phase === "spot" && !A?.sided)) return setPhase("area");
    if (phase === "spot") return setPhase(side && A?.sided ? "area" : "side");
    if (phase === "onset") return setPhase("spot");
    if (phase === "test") return idx > 0 ? setIdx(idx - 1) : setPhase("onset");
    if (phase === "follow") return setPhase("test");
    if (phase === "mechanical") {
      setIdx((A?.tests.length ?? 1) - 1);
      return setPhase("test");
    }
    if (phase === "feel") return setPhase("mechanical");
    if (phase === "summary") return setPhase("feel");
  };

  const restart = () => {
    setArea(null);
    setSide(null);
    setSpot(null);
    setPhase("area");
  };

  const save = (thenAssess: boolean) => {
    if (!result || !summary || !A) return;
    const m = api();
    const sideWord = side === "L" ? "left " : side === "R" ? "right " : "";
    onSave({
      id: uid(),
      createdAt: Date.now(),
      view: "3d",
      angles: {},
      tags: summary.tags,
      thumb: m?.snapshot(),
      painParts: partsFor(A.id, side),
      intensity: summary.intensity,
      label: `Movement check — ${sideWord}${A.label.toLowerCase()}`,
      note: summary.painful.length ? `Hurts: ${summary.painful.map((t) => t.title.toLowerCase()).join(", ")}` : "No movement made it hurt",
      check: result,
    });
    setSaved(true);
    if (thenAssess) onAssess();
  };

  const total = A?.tests.length ?? 0;
  const stepKey = `${phase}-${idx}-${area}`;

  return (
    <div className="card qa" aria-live="polite">
      {phase !== "area" && (
        <div className="qa-top">
          <button className="icon-btn" onClick={back} aria-label="Back">
            ←
          </button>
          {phase === "test" || phase === "follow" ? (
            <div className="qa-dots" aria-label={`Movement ${idx + 1} of ${total}`}>
              {A?.tests.map((t, i) => (
                <span
                  key={t.id}
                  className={
                    "dotp" +
                    (i === idx ? " now" : "") +
                    (answers[t.id] ? ` a-${answers[t.id]}` : "")
                  }
                />
              ))}
            </div>
          ) : (
            <div className="qa-crumb">{A ? `${side ? (side === "L" ? "Left " : "Right ") : ""}${A.label}` : ""}</div>
          )}
          <button className="btn ghost small" onClick={restart}>
            Start over
          </button>
        </div>
      )}

      <div className="qa-step" key={stepKey}>
        {phase === "area" && (
          <>
            <div className="eyebrow">Movement check</div>
            <h2 className="qa-q">Where does it hurt?</h2>
            <p className="muted qa-sub">Tap the sore spot on the mannequin — front or back. I&apos;ll show you some movements to try.</p>
            {showAreas ? (
              <div className="chips qa-choices">
                {AREAS.map((a) => (
                  <button key={a.id} className="chip big" onClick={() => chooseArea(a.id, null)}>
                    {a.label}
                  </button>
                ))}
              </div>
            ) : (
              <button className="btn ghost small" onClick={() => setShowAreas(true)}>
                Or pick from a list
              </button>
            )}
          </>
        )}

        {phase === "side" && A && (
          <>
            <h2 className="qa-q">Which {A.label.toLowerCase()}?</h2>
            <div className="qa-answers two">
              <button className="ans" onClick={() => (setSide("L"), setPhase("spot"))}>
                Left
              </button>
              <button className="ans" onClick={() => (setSide("R"), setPhase("spot"))}>
                Right
              </button>
            </div>
          </>
        )}

        {phase === "spot" && A && (
          <>
            <h2 className="qa-q">Where exactly?</h2>
            <div className="qa-list">
              {A.spots.map((sp) => (
                <button
                  key={sp.id}
                  className={"ans row" + (spot === sp.id ? " on" : "")}
                  onClick={() => {
                    setSpot(sp.id);
                    setIdx(0);
                    startedAt.current = Date.now();
                    setSaved(false);
                    setPhase("onset");
                  }}
                >
                  {sp.label}
                </button>
              ))}
            </div>
          </>
        )}

        {phase === "onset" && A && (
          <>
            <h2 className="qa-q">How did it start?</h2>
            <div className="qa-list">
              {ONSETS.map((o) => (
                <button
                  key={o.id}
                  className={"ans row" + (onset === o.id ? " on" : "")}
                  onClick={() => {
                    setOnset(o.id);
                    setIdx(0);
                    setPhase("test");
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </>
        )}

        {(phase === "test" || phase === "follow") && test && (
          <>
            <div className="eyebrow">
              {test.question ? "Quick question" : `Try this · ${idx + 1} of ${total}`}
            </div>
            <h2 className="qa-q">{test.title}</h2>
            <p className="qa-prompt">{fillSide(test.prompt, side)}</p>
            {phase === "test" &&
              (test.question ? (
                <div className="qa-answers two">
                  <button className="ans tone-mid" onClick={() => answer("hurts")}>
                    Yes
                  </button>
                  <button className="ans tone-ok" onClick={() => answer("none")}>
                    No
                  </button>
                </div>
              ) : (
                <div className="qa-answers">
                  {ANSWERS.map((a) => (
                    <button
                      key={a.id}
                      className={`ans tone-${a.tone}` + (answers[test.id] === a.id ? " on" : "")}
                      onClick={() => answer(a.id)}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              ))}
            {phase === "follow" && test.followUp && (
              <div className="qa-follow">
                <div className="qa-followq">{test.followUp.question}</div>
                <div className="qa-list">
                  {test.followUp.options.map((o) => (
                    <button
                      key={o.id}
                      className="ans row"
                      onClick={() => {
                        setFollow((p) => ({ ...p, [test.id]: o.id }));
                        nextTest();
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {phase === "mechanical" && (
          <>
            <div className="eyebrow">Almost done</div>
            <h2 className="qa-q">Does moving change the pain?</h2>
            <p className="muted qa-sub">Think about any movement or position — does anything make it better or worse?</p>
            <div className="qa-list">
              <button className="ans row" onClick={() => (setMechanical(true), setPhase("feel"))}>
                Yes — some movements or positions change it
              </button>
              <button className="ans row" onClick={() => (setMechanical(false), setPhase("feel"))}>
                No — it&apos;s the same whatever I do
              </button>
              <button className="ans row" onClick={() => (setMechanical(null), setPhase("feel"))}>
                Not sure
              </button>
            </div>
          </>
        )}

        {phase === "feel" && (
          <>
            <h2 className="qa-q">What does it feel like?</h2>
            <p className="muted qa-sub">Pick any that fit.</p>
            <div className="chips">
              {PAIN_TYPES.map((t) => (
                <button
                  key={t}
                  className={"chip" + (types.includes(t) ? " on" : "")}
                  aria-pressed={types.includes(t)}
                  onClick={() => setTypes((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]))}
                >
                  {t}
                </button>
              ))}
            </div>
            <button className="btn primary full" onClick={() => setPhase("summary")}>
              {types.length ? "See my results" : "Skip"}
            </button>
          </>
        )}

        {phase === "summary" && summary && A && (
          <>
            <div className="eyebrow">Your movement check</div>
            <h2 className="qa-q">
              {side ? (side === "L" ? "Left " : "Right ") : ""}
              {A.label.toLowerCase()} · {summary.spot.label.toLowerCase()}
            </h2>
            <ul className="qa-results">
              {A.tests.map((t) => {
                const a = answers[t.id];
                const lbl = t.question ? (a === "hurts" ? "Yes" : a ? "No" : "—") : ANSWERS.find((x) => x.id === a)?.label ?? "—";
                const f = follow[t.id] && t.followUp?.options.find((o) => o.id === follow[t.id])?.label;
                const prevA = previous?.check?.answers[t.id];
                const trend = !t.question && a && prevA ? Math.sign(RANK[prevA] - RANK[a]) : null;
                return (
                  <li key={t.id}>
                    <span className={`res-dot a-${t.question ? (a === "hurts" ? "hurts" : "none") : a ?? "skip"}`} />
                    <span className="grow">
                      {t.title}
                      {f && <span className="muted small-text"> · {f}</span>}
                    </span>
                    <span className="muted small-text">{lbl}</span>
                    {trend !== null && (
                      <span
                        className={"trend t" + trend}
                        title={`Last time: ${ANSWERS.find((x) => x.id === prevA)?.label}`}
                        aria-label={trend > 0 ? "better than last time" : trend < 0 ? "worse than last time" : "same as last time"}
                      >
                        {trend > 0 ? "↑" : trend < 0 ? "↓" : "="}
                      </span>
                    )}
                  </li>
                );
              })}
              {onset && (
                <li>
                  <span className="res-dot" />
                  <span className="grow">Started</span>
                  <span className="muted small-text">{ONSETS.find((o) => o.id === onset)?.label.split(" — ")[0]}</span>
                </li>
              )}
              <li>
                <span className={`res-dot a-${mechanical === false ? "severe" : "none"}`} />
                <span className="grow">Movement changes the pain</span>
                <span className="muted small-text">{mechanical === null ? "Not sure" : mechanical ? "Yes" : "No"}</span>
              </li>
            </ul>
            {previous?.check && (
              <p className="compare small-text">
                {(() => {
                  let better = 0;
                  let worse = 0;
                  for (const t of A.tests) {
                    const a = answers[t.id];
                    const b = previous.check!.answers[t.id];
                    if (t.question || !a || !b) continue;
                    if (RANK[a] < RANK[b]) better++;
                    else if (RANK[a] > RANK[b]) worse++;
                  }
                  const when = new Date(previous.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
                  if (!better && !worse) return `Same as your check on ${when}.`;
                  return `Since ${when}: ${better ? `${better} better` : ""}${better && worse ? ", " : ""}${worse ? `${worse} worse` : ""}.`;
                })()}
              </p>
            )}
            <div className="qa-intensity">
              <span className="pill" style={{ background: summary.painful.length ? intensityColor(summary.intensity) : "var(--t-selfcare-bg)", color: summary.painful.length ? undefined : "var(--t-selfcare)" }}>
                {summary.painful.length ? `${summary.painful.length} movement${summary.painful.length === 1 ? "" : "s"} hurt` : "No movement hurt"}
              </span>
            </div>
            {saved ? (
              <p className="qa-saved">✓ Saved to your log</p>
            ) : (
              <>
                <button className="btn accent full" onClick={() => save(true)}>
                  Save &amp; see what it could be →
                </button>
                <button className="btn ghost full" onClick={() => save(false)}>
                  Just save it
                </button>
              </>
            )}
            <button className="btn ghost full" onClick={restart}>
              Check another area
            </button>
          </>
        )}
      </div>
    </div>
  );
}
