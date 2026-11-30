import {useI18n} from './index';
import {executionEn as en} from './resources.execution.en';
import {executionZhCN as zh} from './resources.execution.zh-CN';
export function useExecutionI18n(){const {locale}=useI18n();return {locale,t:(key:keyof typeof zh)=>(locale==='en'?en:zh)[key]};}
