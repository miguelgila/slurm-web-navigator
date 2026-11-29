import { useEffect, useRef, useState } from "react";

/**
 * Local state for an input bound to a URL parameter. The input updates on every keystroke;
 * the URL is written once typing pauses (`delay` ms), so history.replaceState is not called
 * per keystroke and the router does not re-render the whole view each time.
 * Changes to the URL made elsewhere (links, back button) replace the local value.
 */
export function useDebouncedParam(urlValue: string, write: (v: string) => void, delay = 250): [string, (v: string) => void] {
  const [local, setLocal] = useState(urlValue);
  const [synced, setSynced] = useState(urlValue);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeRef = useRef(write);
  useEffect(() => {
    writeRef.current = write;
  });
  if (urlValue !== synced) {
    // Adjusting state during render is the recommended way to follow a changed input.
    setSynced(urlValue);
    setLocal(urlValue);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const set = (v: string) => {
    setLocal(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      writeRef.current(v);
    }, delay);
  };
  return [local, set];
}
