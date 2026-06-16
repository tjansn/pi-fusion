export function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return text;
  const marker = `\n\n[... truncated ${text.length - maxChars} chars; full output saved in artifacts ...]\n\n`;
  const head = Math.max(0, Math.floor((maxChars - marker.length) * 0.65));
  const tail = Math.max(0, maxChars - marker.length - head);
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`;
}
