import { fill, type Messages } from '@/lib/messages';
import type { Check } from '../server/checks';

type Texts = Messages['status'];

/** One part of Tropis: what it does, and how it is. `result` is still being
 *  asked when the row is first drawn; see StatusList. */
export function CheckRow({
  part,
  texts,
  children,
}: {
  part: keyof Texts['parts'];
  texts: Texts;
  children: React.ReactNode;
}) {
  const { name, about } = texts.parts[part];
  return (
    <li className="check">
      <div>
        <h2>{name}</h2>
        <p>{about}</p>
      </div>
      <div className="check-result">{children}</div>
    </li>
  );
}

/** Waits for its check, so only this spot of the page waits. */
export async function CheckResult({
  check,
  texts,
}: {
  check: Promise<Check>;
  texts: Texts;
}) {
  const { state, ms } = await check;
  return (
    <>
      <span className={`state state-${state}`}>{texts.states[state]}</span>
      {ms !== null && <small>{fill(texts.took, { ms })}</small>}
    </>
  );
}
