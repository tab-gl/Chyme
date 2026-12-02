/**
 * The hero console.
 *
 * A faithful, static picture of the product doing its job: one request, a
 * provider that cannot answer, the next best model taking over, and the
 * cost of the whole thing in one line. It is a decorative artifact — it
 * carries no information the surrounding copy does not — so it is hidden
 * from assistive technology, and it animates only opacity and transform.
 */

const LINES: ReadonlyArray<{ text: string; tone: 'command' | 'muted' | 'warn' | 'ok' | 'answer' }> =
  [
    { text: '$ chyme chat --model auto "Ship it."', tone: 'command' },
    {
      text: '▸ openai/gpt-6.2-sol        429 rate_limited     118 ms   est $0.00021',
      tone: 'warn',
    },
    { text: '▸ gemini/gemini-3.8-flash    200 OK               96 ms   est $0.00003', tone: 'ok' },
    { text: '↳ Ship when the checks are green. Merge behind a flag.', tone: 'answer' },
  ];

const TONE_CLASS: Record<(typeof LINES)[number]['tone'], string> = {
  command: 'text-[#F5EFE4]',
  muted: 'text-[#8D8477]',
  warn: 'text-[#F5B06B]',
  ok: 'text-[#7CDA8F]',
  answer: 'text-[#F5EFE4]',
};

/**
 * HeroConsole renders the decorative transcript.
 */
export function HeroConsole() {
  return (
    <div
      aria-hidden="true"
      className="mx-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[#2B241E] bg-[#171310] text-left shadow-[0_32px_80px_-40px_rgba(23,19,16,0.9),0_0_0_1px_rgba(248,104,0,0.08)_inset]"
    >
      <div className="flex items-center gap-2 border-b border-[#2B241E] px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-[#3A322B]" />
        <span className="size-2.5 rounded-full bg-[#3A322B]" />
        <span className="size-2.5 rounded-full bg-[#F86800]/80" />
        <span className="ml-2 font-mono text-[0.65rem] uppercase tracking-[0.18em] text-[#8D8477]">
          chyme — zsh
        </span>
        <span className="ml-auto rounded-full border border-[#2B241E] px-2 py-0.5 font-mono text-[0.6rem] uppercase tracking-[0.16em] text-[#A79C8E]">
          example
        </span>
      </div>
      <div className="space-y-2 px-5 py-5 font-mono text-[0.72rem] leading-relaxed sm:text-[0.78rem]">
        {LINES.map((line, index) => (
          <p
            key={index}
            className={`animate-[chyme-line-in_0.5s_ease-out_both] whitespace-nowrap ${TONE_CLASS[line.tone]}`}
            style={{ animationDelay: `${0.5 + index * 0.22}s` }}
          >
            {line.text}
          </p>
        ))}
        <p
          className="animate-[chyme-line-in_0.5s_ease-out_both]"
          style={{ animationDelay: '1.5s' }}
        >
          <span className="mr-1 inline-block h-3.5 w-2 translate-y-[3px] rounded-[2px] bg-[#F86800] animate-[chyme-caret-blink_1.1s_steps(1)_infinite]" />
        </p>
      </div>
    </div>
  );
}
