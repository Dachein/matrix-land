import {useI18n} from './index';
import {verificationZhCN as zh} from './resources.verification.zh-CN';
import {verificationEn as en} from './resources.verification.en';
export function useVerificationI18n(){const {locale}=useI18n();return{locale,t:(key:keyof typeof zh)=>(locale==='en'?en:zh)[key]};}
