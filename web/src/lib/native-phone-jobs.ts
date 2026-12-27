import { phoneSurfacesAvailable } from './native-phone.js';

export type PhonePlace = {name:string;latitude:number;longitude:number;radiusMeters:number;transitions:string[]};
export type PhoneTrigger = {notification?:{packageName:string;titleContains?:string;textContains?:string};location?:PhonePlace;id?:string;since?:string};
export type PhoneEvent = {id:string;type:string;at:string;notification?:{packageName:string;appName:string;title:string;text:string};location?:PhonePlace};
export type PhoneJobAccess = {
  available:boolean;connected?:boolean;notificationAccess?:boolean;notificationConnected?:boolean;
  fineLocation?:boolean;backgroundLocation?:boolean;locationEnabled?:boolean;locationReady?:boolean;
  locationSupported?:boolean;locationServiceError?:boolean;
  apps?:{packageName:string;label:string}[];requestId?:string;position?:{latitude:number;longitude:number;accuracy:number};error?:string;
};
export function requestPhoneJobAccess(action:'status'|'notifications'|'location'|'position',requestId?:string):boolean {
  if(!phoneSurfacesAvailable())return false;
  (window as Window&{chisoPhone?:{postMessage(message:string):void}}).chisoPhone?.postMessage(JSON.stringify({type:'job-triggers',action,requestId}));
  return true;
}
