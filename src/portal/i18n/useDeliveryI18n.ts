import {useI18n} from './index';
import {deliveryZhCN as zh} from './resources.delivery.zh-CN';
import {deliveryEn as en} from './resources.delivery.en';
type Key = keyof typeof zh;
export function useDeliveryI18n() {
  const {locale} = useI18n();
  return {locale,t:(key:Key)=>(locale==='en'?en:zh)[key]};
}
