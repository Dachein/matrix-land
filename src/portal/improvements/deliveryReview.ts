import type {DeliveryView} from '../../shared/improvementDelivery.ts';
export function canAcceptDelivery(view:DeliveryView|undefined){
 const selected=view?.delivery;if(!selected)return false;
 if(!selected.report.checks.every(check=>check.outcome==='passed')||!selected.runAvailable||(selected.report.run&&selected.run?.status!=='completed'))return false;
 if(view?.verificationRequired||selected.report.verification){
  return !!selected.report.verification&&selected.verificationAvailable===true&&selected.verificationCurrent===true&&selected.verification?.result?.outcome==='passed'&&selected.verification.state==='passed'&&selected.verification.requestId===selected.report.verification.requestId&&selected.verification.candidate.sha256===selected.report.verification.candidateSha256;
 }
 return true;
}
