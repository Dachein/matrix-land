import {useEffect,useRef} from 'react';
import {ButtonLink} from '../../../../src/portal/components/Button';
import {useI18n} from '../../../../src/portal/i18n';
import {objectRef,type ImprovementEvidenceKind} from '../../../../src/shared/dataMap';
import {portalRoutePath} from '../routing/portalRoutes';

export function ImprovementEvidenceLink({kind,id}: {kind:ImprovementEvidenceKind; id:string}) {
  const {t}=useI18n();
  return <ButtonLink size="compact" href={portalRoutePath({page:'data-map',ref:objectRef({kind,id})})}>{t('map.openEvidenceInMap')}</ButtonLink>;
}

export function useImprovementEvidenceFocus(ready: boolean) {
  const element=useRef<HTMLElement>(null), focused=useRef(false);
  useEffect(()=>{
    if (!ready || focused.current || !element.current) return;
    focused.current=true;
    element.current.focus({preventScroll:true});
    element.current.scrollIntoView({block:'start'});
  },[ready]);
  return element;
}
