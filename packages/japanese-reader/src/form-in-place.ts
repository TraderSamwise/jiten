import { isNoNegativeInN, NEGATIVE_N_REASON } from "./negative-n";
import { isNoOlderForm, isOlderForm } from "./old-okurigana";
import { isNoTeOruHere } from "./te-oru";

interface Form {
  reasons: readonly string[];
  word?: string;
}

/** Whether only the text around a form tells that it is one: 知らん, 思ふ and 近き. */
export const dependsOnPlace = (form: Form): boolean =>
  form.reasons[0] === NEGATIVE_N_REASON || isOlderForm(form);

/** Whether `surface` is something else where it stands: 佐|渡さん, 柳生|へ. `onPage` is the text from it on. */
export const isNoFormHere = (
  form: Form,
  surface: string,
  before: string,
  onPage: string,
): boolean =>
  isNoTeOruHere(form, surface, before, onPage) ||
  (form.reasons[0] === NEGATIVE_N_REASON
    ? isNoNegativeInN(surface, before, onPage)
    : isNoOlderForm(form, surface, before, onPage));
