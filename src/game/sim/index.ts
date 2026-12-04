/** 결정적 시뮬레이션 공개 API. 이 폴더는 브라우저 API·Pixi·React 를 import 하지 않는다. */
export * from "./types";
export * from "./world";
export * from "./tick";
export * from "./rng";
export * from "./nav";
export * from "./wave";
export { dealDamage, applyStatus, hasStatus, isDisabled } from "./reactions";
