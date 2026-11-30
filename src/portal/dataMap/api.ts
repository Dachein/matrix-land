import type {MapPage,MapDetail} from '../../shared/dataMap';
export class DataMapError extends Error {readonly status:number;constructor(status:number){super('data_map_request_failed');this.status=status;}}
async function read<T>(path:string,signal?:AbortSignal):Promise<T>{const response=await fetch('/api/data-map'+path,{credentials:'same-origin',signal});if(!response.ok)throw new DataMapError(response.status);return response.json() as Promise<T>;}
export const dataMapClient={list:(kind:string,after?:string,signal?:AbortSignal,parent?:string)=>read<MapPage>('?'+new URLSearchParams({kind,...(after?{after}:{}),...(parent?{parent}:{})}),signal),detail:(ref:string,signal?:AbortSignal)=>read<MapDetail>('/object?'+new URLSearchParams({ref}),signal)};
