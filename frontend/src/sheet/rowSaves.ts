import { useRef } from "react";

import { updateApplication } from "../api/client";
import type { Application, ApplicationPatch } from "../api/types";

/**
 * Saves each row's edits in order: a save waits for the previous one to the same row and sends the newest version
 * either has seen, so quick successive edits to one row don't conflict with each other.
 */
export type SaveApplication = (snapshot: Application, patch: ApplicationPatch) => Promise<Application>;

export function useRowSaves(): SaveApplication {
  const saves = useRef(new Map<string, Promise<Application>>());
  return function saveApplication(snapshot: Application, patch: ApplicationPatch) {
    const previous = saves.current.get(snapshot.application_id);
    const send = (latest?: Application) => updateApplication(snapshot.application_id, {
      ...patch,
      expected_version: Math.max(snapshot.version, latest?.version ?? snapshot.version),
    });
    const pending = previous ? previous.then(send, () => send()) : send();
    saves.current.set(snapshot.application_id, pending);
    return pending;
  };
}
