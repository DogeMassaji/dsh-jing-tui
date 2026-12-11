/** Same detection pi-tui's alt-screen uses; kept local because it is not re-exported. */
export function isImageLine(line: string): boolean {
  return line.includes('\u001b_G') || line.includes('\u001b]1337;File=')
}
