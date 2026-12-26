/**
 * The Host's advice line (`describeAdvice`). It heads the sheet (`root`, the HUD's root), so it shows above the bar
 * folded or open and never covers it. Returns its draw: the line's words, or undefined to hide it.
 */
export function adviceLine(root: HTMLElement): (text: string | undefined) => void {
  const line = document.createElement('p');
  line.className = 'advice';
  line.setAttribute('role', 'status');
  line.hidden = true;
  root.prepend(line);
  return (text) => {
    line.hidden = text === undefined;
    if (text !== undefined && line.textContent !== text) line.textContent = text;
  };
}
