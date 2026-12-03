/**
 * The actor card's receiver attach control (fix 5.1): choose an existing
 * receiver (or "New receiver") and press `Move onto actor`. An existing one
 * moves onto the actor in one scene save; "New receiver" creates one there
 * (the old "+ Attach RX here"). Routed receivers are listed but disabled.
 */
import { useState } from "react";
import type { Actor, Scene } from "../types/api";
import { NEW_RECEIVER, attachChoices, moveOntoTitle } from "../utils/routeInspector";

export interface AttachReceiverSelectProps {
  actor: Actor;
  scene: Scene;
  disabled: boolean;
  /** existingId undefined = create a new receiver on the actor. */
  onAttach: (existingId: string | undefined) => void;
}

export function AttachReceiverSelect({ actor, scene, disabled, onAttach }: AttachReceiverSelectProps) {
  const [choice, setChoice] = useState("");
  const choices = attachChoices(scene);
  // A chosen receiver that stopped being eligible (routed, attached, deleted)
  // falls back to the placeholder.
  const valid = choices.some((c) => c.value === choice && !c.disabled);
  const current = valid ? choice : "";
  return (
    <>
      <select
        value={current}
        disabled={disabled}
        aria-label={`Receiver to put on ${actor.id}`}
        onChange={(e) => setChoice(e.target.value)}
      >
        <option value="">Choose receiver…</option>
        {choices.map((c) => (
          <option key={c.value} value={c.value} disabled={c.disabled}>
            {c.label}
          </option>
        ))}
      </select>
      <button
        disabled={disabled || !current}
        title={moveOntoTitle(actor, current)}
        onClick={() => {
          onAttach(current === NEW_RECEIVER ? undefined : current);
          setChoice("");
        }}
      >
        Move onto actor
      </button>
    </>
  );
}
