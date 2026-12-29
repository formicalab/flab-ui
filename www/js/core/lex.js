// The tokenizer behind the code editor's highlighters. Pure.

// Splits `text` into [{ kind, text }]. At each position the first of `lexemes` ([kind, sticky regex]) that matches wins, so
// their order matters. A character none of them matches is a token of kind '', so the tokens always join back into `text`.
export function lex(text, lexemes) {
  const out = [];
  for (let i = 0; i < text.length;) {
    let token = { kind: '', text: text[i] };
    for (const [kind, re] of lexemes) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m?.[0]) { token = { kind, text: m[0] }; break; }
    }
    out.push(token);
    i += token.text.length;
  }
  return out;
}
