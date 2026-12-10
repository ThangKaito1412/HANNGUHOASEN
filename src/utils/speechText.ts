/**
 * Bỏ số thứ tự đứng đầu câu trước khi đọc, ví dụ "1. 你好", "(2) 你好", "3、你好", "① 你好", "4 你好".
 * Giữ nguyên số thật như "3.5元", "10点", "1:30".
 */
const LEADING_ORDINAL =
  /^\s*(?:[（(]\s*\d{1,3}\s*[)）]|\d{1,3}\s*(?:[)）、]|[.．:：](?!\d))|[①-⑳⓪❶-❿]|\d{1,3}\s+(?=[㐀-鿿A-Za-z]))\s*/;

export function stripLeadingOrdinal(text: string): string {
  let t = text;
  // có thể có "1. (2) ..." lặp nên bỏ tối đa 2 lần
  for (let i = 0; i < 2; i++) {
    const next = t.replace(LEADING_ORDINAL, '');
    if (next === t || !next.trim()) break;
    t = next;
  }
  return t;
}
