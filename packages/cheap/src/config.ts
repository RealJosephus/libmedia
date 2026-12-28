import { SELF } from '@libmedia/common/constant'
import { browser, os, support } from '@libmedia/common'
import { browserHeapLimits, decoderThreadCount } from './heapBudget'

export { decoderThreadCount }
export { hasMobileWebKitFeatures } from './heapBudget'

const ENV: {
  CHEAP_DISABLE_THREAD: boolean
  CHEAP_HEAP_INITIAL: number
  CHEAP_HEAP_MAXIMUM: number
} = defined(ENV_NODE) ? process.env : SELF

/**
 * 是否使用多线程
 */
export const USE_THREADS = defined(ENABLE_THREADS) && (support.thread || defined(ENV_NODE)) && !ENV.CHEAP_DISABLE_THREAD

/**
 * 栈地址对齐
 * 栈地址至少是 16 字节对齐，因为 wasm 的基本类型中最大是 v128 16 字节
 */
export let STACK_ALIGNMENT = 16

/**
 * 栈大小，应为 STACK_ALIGNMENT 的整数倍
 */
export let STACK_SIZE = 1024 * 1024

/**
 * 堆保留段，可用于静态数据区分配
 */
export const HEAP_OFFSET = 1024

/**
 * 堆初始大小
 */
export let HEAP_INITIAL: uint32 = Number(ENV.CHEAP_HEAP_INITIAL ?? defined(CHEAP_HEAP_INITIAL))

export const HEAP_LIMITS = ENV.CHEAP_HEAP_MAXIMUM != null ? [Number(ENV.CHEAP_HEAP_MAXIMUM)]
  : defined(ENV_NODE) ? [defined(WASM_64) ? 262144 : 65536]
    : USE_THREADS && os.ios && !browser.checkVersion(os.version, '18', true) ? [8192, 4096]
      : browserHeapLimits(SELF.navigator, SELF)

export let HEAP_MAXIMUM: uint32 = HEAP_LIMITS[0]

export function setHeapLimits(initial: uint32, maximum: uint32) {
  HEAP_INITIAL = initial
  HEAP_MAXIMUM = maximum
  if (!defined(ENV_NODE)) {
    ENV.CHEAP_HEAP_MAXIMUM = maximum
  }
}
