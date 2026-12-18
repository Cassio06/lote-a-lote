import type { NavSectionId } from '../../app/navigation'

/** Id do painel da aba atual; o chamador o aplica ao `role="tabpanel"` que envolve a tela. */
export const SECTION_TABPANEL_ID = 'secao-painel'

export function sectionTabId(id: NavSectionId): string {
  return `secao-aba-${id}`
}
