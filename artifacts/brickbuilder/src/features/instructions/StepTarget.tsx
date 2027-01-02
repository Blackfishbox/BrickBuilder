import { useState } from "react";

interface StepTargetProps {
  label: string;
  /** Spoken name of the button; the visible text stays short. */
  actionLabel(number: number): string;
  action: string;
  steps: number;
  /** Number of the step that is no valid target, because parts or step are already there. */
  here?: number;
  suggested?: number;
  testId: string;
  onChoose(index: number): void;
}

/** A step number and a button, so that any step can be reached without paging to it. */
export default function StepTarget({ label, action, actionLabel, steps, here, suggested, testId, onChoose }: StepTargetProps) {
  const [value, setValue] = useState(suggested ? String(suggested) : "");
  const number = Number(value);
  const valid = value.trim() !== "" && Number.isInteger(number) && number >= 1 && number <= steps && number !== here;
  return (
    <form className="ins-target" onSubmit={event => { event.preventDefault(); if (valid) onChoose(number - 1); }}>
      <label><span>{label}</span>
        <input type="number" inputMode="numeric" min={1} max={steps} step={1} value={value} aria-label={label}
          onFocus={event => event.target.select()} onChange={event => setValue(event.target.value)}
          data-testid={`input-instructions-${testId}`} /></label>
      <button type="submit" className="ins-primary" disabled={!valid} aria-label={valid ? actionLabel(number) : action}
        data-testid={`button-instructions-${testId}`}>
        <span className="ins-wide">{action}</span><span className="ins-narrow" aria-hidden="true">OK</span></button>
    </form>
  );
}
