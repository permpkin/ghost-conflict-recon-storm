export function find<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

/** A new element with text or children. Text is never parsed as HTML. */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...content: (string | Node)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...content);
  return el;
}

export function makeButton(text: string, run: () => void): HTMLButtonElement {
  const b = make("button", "", text);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}
