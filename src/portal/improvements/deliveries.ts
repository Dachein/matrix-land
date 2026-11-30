import type { DeliveryDecision, DeliveryReport, DeliveryView } from '../../shared/improvementDelivery';
import { ImprovementError } from './api';
async function request<T>(id: string, suffix: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/improvements/${encodeURIComponent(id)}/deliveries${suffix}`, {credentials:'same-origin',...init});
  if (!response.ok) throw new ImprovementError(response.status);
  return response.json() as Promise<T>;
}
export const deliveriesClient = {
  read(id: string, options: {before?:number;delivery?:string} = {}, signal?:AbortSignal) {
    const query = new URLSearchParams(Object.entries(options).map(([key,value])=>[key,String(value)]));
    return request<DeliveryView>(id,'?'+query,{signal});
  },
  submit: (id:string,baseRevision:number,report:DeliveryReport,key:string) => request(id,'',{method:'POST',headers:{'content-type':'application/json','idempotency-key':key},body:JSON.stringify({baseRevision,report})}),
  review: (id:string,baseRevision:number,deliveryId:string,decision:DeliveryDecision,reason:string,key:string) => request(id,'/review',{method:'POST',headers:{'content-type':'application/json','idempotency-key':key},body:JSON.stringify({baseRevision,deliveryId,decision,reason,confirmed:true})})
};
