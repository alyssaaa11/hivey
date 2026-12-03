import { useState } from "react";
import type { Answer, PendingQuestion } from "../lib/questions";
import { answerKeys } from "../lib/questions";
import type { KeyStep } from "../lib/questions";

/** The question an agent waits on in its terminal (AskUserQuestion), with its options as buttons.
 *  One single-select question answers with one click; otherwise pick each one, then Send.
 *  `onSend` presses the keys in its pane; without it (a terminal outside hivey) it is read-only. */
export function QuestionCard({ q, label, onSend }: { q: PendingQuestion; label?: string; onSend?: (steps: KeyStep[]) => Promise<void> }) {
  const [answers, setAnswers] = useState<(Answer | undefined)[]>(() => q.questions.map(() => undefined));
  const [typed, setTyped] = useState<string[]>(() => q.questions.map(() => ""));
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const oneClick = q.questions.length === 1 && !q.questions[0].multiSelect;
  const disabled = !onSend || state !== "idle";

  const send = (all: Answer[]) => {
    if (!onSend) return;
    setState("sending");
    setError(null);
    let steps: KeyStep[];
    try {
      steps = answerKeys(q.questions, all);
    } catch (e) {
      setState("idle");
      setError(String(e));
      return;
    }
    onSend(steps).then(
      () => setState("sent"),
      (e) => {
        // Some keys may have gone through and moved its cursor: another click could pick the wrong option.
        setState("failed");
        setError(`not fully sent (${e}): answer it in its terminal (🖥️ Terminal)`);
      },
    );
  };
  const set = (i: number, a: Answer | undefined) => setAnswers((xs) => xs.map((x, j) => (j === i ? a : x)));
  const ready = answers.every((a) => a && (!("picks" in a) || a.picks.length > 0));

  return (
    <div className="question-card">
      <div className="qc-who">{label ?? "Claude"} is asking{onSend ? "" : " (answer it in its terminal)"}</div>
      {q.questions.map((qq, i) => {
        const a = answers[i];
        const picked = (k: number) => !!a && (("pick" in a && a.pick === k) || ("picks" in a && a.picks.includes(k)));
        return (
          <div key={i} className="qc-q">
            {qq.header && <span className="qc-header">{qq.header}</span>}
            <div className="qc-text">{qq.question}</div>
            <div className="qc-options">
              {qq.options.map((o, k) => (
                <button
                  key={k}
                  className={picked(k) ? "picked" : ""}
                  disabled={disabled}
                  title={o.description}
                  onClick={() => {
                    if (oneClick) return send([{ pick: k }]);
                    if (qq.multiSelect) {
                      const cur = a && "picks" in a ? a.picks : [];
                      set(i, { picks: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] });
                    } else set(i, { pick: k });
                  }}
                >
                  <span className="qc-label">{qq.multiSelect ? (picked(k) ? "☑ " : "☐ ") : ""}{o.label}</span>
                  {o.description && <span className="qc-desc">{o.description}</span>}
                </button>
              ))}
            </div>
            {!qq.multiSelect && (
              <form
                className="qc-typed"
                onSubmit={(e) => {
                  e.preventDefault();
                  const t = typed[i].trim();
                  if (!t) return;
                  if (oneClick) send([{ text: t }]);
                  else set(i, { text: t });
                }}
              >
                <input
                  value={typed[i]}
                  disabled={disabled}
                  placeholder="Or type your own answer…"
                  onChange={(e) => {
                    const t = e.target.value;
                    setTyped((xs) => xs.map((x, j) => (j === i ? t : x)));
                    if (!oneClick) set(i, t.trim() ? { text: t.trim() } : undefined);
                  }}
                />
              </form>
            )}
          </div>
        );
      })}
      {!oneClick && (
        <button className="qc-send" disabled={disabled || !ready} onClick={() => send(answers as Answer[])}>
          Send answers
        </button>
      )}
      {state === "sending" && <div className="muted small">answering in its terminal…</div>}
      {state === "sent" && <div className="muted small">answered</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
