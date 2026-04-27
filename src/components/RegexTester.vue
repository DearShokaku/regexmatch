<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue'

interface RegexPattern {
  name: string
  pattern: string
  flags: string
  description: string
}

interface MatchGroup {
  name: string | null
  value: string
  index: number
}

interface MatchResult {
  fullMatch: string
  index: number
  groups: MatchGroup[]
}

const DEBOUNCE_DELAY = 300
const TIMEOUT_MS = 5000

const regexPattern = ref('')
const testText = ref('')
const flags = ref({
  g: true,
  i: false,
  m: true,
  s: false,
  u: false
})

const commonPatterns: RegexPattern[] = [
  {
    name: '邮箱地址',
    pattern: '[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}',
    flags: 'gi',
    description: '匹配标准邮箱地址格式'
  },
  {
    name: '手机号',
    pattern: '1[3-9]\\d{9}',
    flags: 'g',
    description: '匹配中国大陆手机号'
  },
  {
    name: 'URL',
    pattern: 'https?://[a-zA-Z0-9-]+(\\.[a-zA-Z0-9-]+)+([/?#][^\\s]*)?',
    flags: 'gi',
    description: '匹配HTTP/HTTPS URL'
  },
  {
    name: 'IP地址',
    pattern: '\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}',
    flags: 'g',
    description: '匹配IPv4地址'
  },
  {
    name: '日期格式',
    pattern: '\\d{4}[-/年]\\d{1,2}[-/月]\\d{1,2}[日]?',
    flags: 'g',
    description: '匹配常见日期格式'
  },
  {
    name: 'HTML标签',
    pattern: '<[^>]+>',
    flags: 'g',
    description: '匹配HTML标签'
  },
  {
    name: '数字',
    pattern: '-?\\d+(\\.\\d+)?',
    flags: 'g',
    description: '匹配整数或小数'
  },
  {
    name: '中文',
    pattern: '[\\u4e00-\\u9fa5]+',
    flags: 'g',
    description: '匹配中文字符'
  }
]

const flagString = computed(() => {
  let str = ''
  if (flags.g) str += 'g'
  if (flags.i) str += 'i'
  if (flags.m) str += 'm'
  if (flags.s) str += 's'
  if (flags.u) str += 'u'
  return str
})

const regexError = ref<string | null>(null)
const matchResults = ref<MatchResult[]>([])
const performanceTime = ref<number>(0)
const totalMatches = ref<number>(0)
const isProcessing = ref(false)
const isTimedOut = ref(false)

let debounceTimer: number | null = null
let regexWorker: Worker | null = null
let currentRequestId: string | null = null
let workerTimeoutTimer: number | null = null
let requestStartTime: number = 0

function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

function debounce(func: () => void, delay: number) {
  return () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = window.setTimeout(func, delay)
  }
}

function initWorker() {
  try {
    regexWorker = new Worker(new URL('../workers/regexWorker.ts', import.meta.url), {
      type: 'module'
    })
    
    regexWorker.onmessage = (e: MessageEvent) => {
      const { id, success, error, results, totalMatches: count, executionTime } = e.data
      
      if (id !== currentRequestId) {
        return
      }
      
      clearWorkerTimeout()
      isProcessing.value = false
      
      if (!success) {
        regexError.value = error || '未知错误'
        matchResults.value = []
        totalMatches.value = 0
        isTimedOut.value = false
      } else {
        regexError.value = null
        matchResults.value = results || []
        totalMatches.value = count || 0
        performanceTime.value = executionTime || 0
        isTimedOut.value = false
      }
    }
    
    regexWorker.onerror = (error) => {
      console.error('Worker error:', error)
      clearWorkerTimeout()
      isProcessing.value = false
      regexError.value = 'Worker 内部错误'
    }
  } catch (error) {
    console.error('Failed to create worker:', error)
    regexError.value = '无法创建 Worker 线程'
  }
}

function terminateWorker() {
  clearWorkerTimeout()
  if (regexWorker) {
    regexWorker.terminate()
    regexWorker = null
  }
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

function clearWorkerTimeout() {
  if (workerTimeoutTimer !== null) {
    clearTimeout(workerTimeoutTimer)
    workerTimeoutTimer = null
  }
}

function handleWorkerTimeout() {
  if (!currentRequestId) return
  
  console.warn('Regex execution timed out, terminating worker...')
  
  terminateWorker()
  
  isProcessing.value = false
  isTimedOut.value = true
  regexError.value = `正则匹配超时，已强制终止（超时限制: ${TIMEOUT_MS / 1000}秒）`
  performanceTime.value = TIMEOUT_MS
  
  initWorker()
}

function executeRegex() {
  if (!regexWorker) {
    initWorker()
    if (!regexWorker) return
  }

  if (!regexPattern.value) {
    clearWorkerTimeout()
    matchResults.value = []
    totalMatches.value = 0
    performanceTime.value = 0
    regexError.value = null
    isProcessing.value = false
    isTimedOut.value = false
    return
  }

  clearWorkerTimeout()
  
  isProcessing.value = true
  regexError.value = null
  isTimedOut.value = false
  
  currentRequestId = generateRequestId()
  requestStartTime = performance.now()
  
  workerTimeoutTimer = window.setTimeout(handleWorkerTimeout, TIMEOUT_MS)
  
  regexWorker.postMessage({
    id: currentRequestId,
    pattern: regexPattern.value,
    flags: flagString.value,
    text: testText.value
  })
}

const debouncedExecuteRegex = debounce(executeRegex, DEBOUNCE_DELAY)

const highlightedText = computed(() => {
  if (!regexPattern.value || regexError.value || matchResults.value.length === 0) {
    return escapeHtml(testText.value)
  }
  
  const text = testText.value
  let result = ''
  let lastIndex = 0
  
  const sortedMatches = [...matchResults.value].sort((a, b) => a.index - b.index)
  
  for (const match of sortedMatches) {
    if (match.index > lastIndex) {
      result += escapeHtml(text.substring(lastIndex, match.index))
    }
    
    const matchText = text.substring(match.index, match.index + match.fullMatch.length)
    result += `<span class="match-highlight">${escapeHtml(matchText)}</span>`
    
    lastIndex = match.index + match.fullMatch.length
  }
  
  if (lastIndex < text.length) {
    result += escapeHtml(text.substring(lastIndex))
  }
  
  return result
})

const escapeHtml = (text: string): string => {
  const div = document.createElement('div')
  div.textContent = text
  return div.innerHTML
}

const selectPattern = (pattern: RegexPattern) => {
  regexPattern.value = pattern.pattern
  
  flags.g = pattern.flags.includes('g')
  flags.i = pattern.flags.includes('i')
  flags.m = pattern.flags.includes('m')
  flags.s = pattern.flags.includes('s')
  flags.u = pattern.flags.includes('u')
}

watch([regexPattern, testText, flagString], () => {
  debouncedExecuteRegex()
})

onUnmounted(() => {
  terminateWorker()
})
</script>

<template>
  <div class="regex-tester">
    <header class="app-header">
      <h1 class="app-title">
        <span class="title-prefix">/</span>
        <span class="title-main">RegexMatch</span>
        <span class="title-suffix">/</span>
      </h1>
      <p class="app-subtitle">正则表达式在线测试工具</p>
      <div v-if="isProcessing" class="processing-indicator">
        <span class="spinner"></span>
        <span>正在匹配中...</span>
      </div>
    </header>

    <div class="main-container">
      <div class="left-panel">
        <div class="section">
          <div class="section-header">
            <h2 class="section-title">常用正则库</h2>
            <span class="pattern-count">{{ commonPatterns.length }} 个模板</span>
          </div>
          <div class="patterns-grid">
            <div
              v-for="pattern in commonPatterns"
              :key="pattern.name"
              class="pattern-card"
              @click="selectPattern(pattern)"
            >
              <div class="pattern-name">{{ pattern.name }}</div>
              <div class="pattern-desc">{{ pattern.description }}</div>
              <div class="pattern-preview">/{{ pattern.pattern }}/{{ pattern.flags }}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="right-panel">
        <div class="section">
          <div class="section-header">
            <h2 class="section-title">正则表达式</h2>
            <div class="regex-input-wrapper">
              <span class="regex-delimiter">/</span>
              <input
                v-model="regexPattern"
                type="text"
                class="regex-input"
                placeholder="输入正则表达式..."
                autocomplete="off"
              />
              <span class="regex-delimiter">/</span>
              <span class="flags-display">{{ flagString }}</span>
            </div>
          </div>

          <div class="flags-section">
            <div class="flags-label">修饰符:</div>
            <div class="flags-grid">
              <label class="flag-item" :class="{ active: flags.g }">
                <input type="checkbox" v-model="flags.g" />
                <span class="flag-char">g</span>
                <span class="flag-desc">全局匹配</span>
              </label>
              <label class="flag-item" :class="{ active: flags.i }">
                <input type="checkbox" v-model="flags.i" />
                <span class="flag-char">i</span>
                <span class="flag-desc">忽略大小写</span>
              </label>
              <label class="flag-item" :class="{ active: flags.m }">
                <input type="checkbox" v-model="flags.m" />
                <span class="flag-char">m</span>
                <span class="flag-desc">多行模式</span>
              </label>
              <label class="flag-item" :class="{ active: flags.s }">
                <input type="checkbox" v-model="flags.s" />
                <span class="flag-char">s</span>
                <span class="flag-desc">点号匹配换行</span>
              </label>
              <label class="flag-item" :class="{ active: flags.u }">
                <input type="checkbox" v-model="flags.u" />
                <span class="flag-char">u</span>
                <span class="flag-desc">Unicode模式</span>
              </label>
            </div>
          </div>

          <div v-if="regexError" class="error-message" :class="{ 'timeout-error': isTimedOut }">
            <span class="error-icon">{{ isTimedOut ? 'T' : '!' }}</span>
            {{ regexError }}
            <span v-if="isTimedOut" class="timeout-hint">
              (超时限制: {{ TIMEOUT_MS / 1000 }}秒)
            </span>
          </div>
        </div>

        <div class="section">
          <div class="section-header">
            <h2 class="section-title">测试文本</h2>
            <div class="text-stats">
              <span>{{ testText.length }} 字符</span>
              <span>{{ testText.split('\n').length }} 行</span>
            </div>
          </div>
          <div class="text-input-container">
            <textarea
              v-model="testText"
              class="text-input"
              placeholder="输入要测试的文本..."
              rows="8"
              spellcheck="false"
            ></textarea>
          </div>
        </div>

        <div class="section">
          <div class="section-header">
            <h2 class="section-title">匹配结果</h2>
            <div class="result-stats">
              <span class="match-count">
                <span class="stat-value">{{ totalMatches }}</span>
                <span class="stat-label">匹配数</span>
              </span>
              <span class="performance">
                <span class="stat-value">{{ performanceTime.toFixed(2) }}ms</span>
                <span class="stat-label">耗时</span>
              </span>
            </div>
          </div>

          <div v-if="totalMatches > 0" class="highlight-container">
            <h3 class="subsection-title">高亮预览</h3>
            <div
              class="highlighted-text"
              v-html="highlightedText"
            ></div>
          </div>

          <div v-if="matchResults.length > 0" class="matches-list">
            <h3 class="subsection-title">匹配详情</h3>
            <div
              v-for="(match, index) in matchResults"
              :key="index"
              class="match-item"
            >
              <div class="match-header">
                <span class="match-index">#{{ index + 1 }}</span>
                <span class="match-position">位置: {{ match.index }}</span>
              </div>
              <div class="match-full">
                <span class="match-label">完整匹配:</span>
                <code class="match-value">{{ match.fullMatch }}</code>
              </div>
              <div v-if="match.groups.length > 0" class="match-groups">
                <span class="match-label">分组捕获:</span>
                <div class="groups-grid">
                  <div
                    v-for="(group, gIndex) in match.groups"
                    :key="gIndex"
                    class="group-item"
                  >
                    <span class="group-name">{{ group.name }}:</span>
                    <code class="group-value">{{ group.value }}</code>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="!regexError && regexPattern && !isProcessing" class="no-matches">
            没有找到匹配项
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.regex-tester {
  min-height: 100vh;
  background: linear-gradient(135deg, #0a0a0a 0%, #1a1a2e 50%, #0f3460 100%);
  color: #e0e0e0;
  font-family: 'Fira Code', 'Consolas', 'Monaco', monospace;
}

.app-header {
  text-align: center;
  padding: 2rem 1rem;
  border-bottom: 1px solid rgba(0, 255, 136, 0.2);
  background: rgba(0, 0, 0, 0.3);
  position: relative;
}

.processing-indicator {
  position: absolute;
  top: 50%;
  right: 2rem;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: #00d4ff;
  font-size: 0.9rem;
}

.spinner {
  width: 16px;
  height: 16px;
  border: 2px solid rgba(0, 212, 255, 0.3);
  border-top: 2px solid #00d4ff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}

.app-title {
  font-size: 2.5rem;
  margin: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
}

.title-prefix,
.title-suffix {
  color: #00ff88;
  font-size: 3rem;
}

.title-main {
  color: #00d4ff;
  text-shadow: 0 0 10px rgba(0, 212, 255, 0.5);
  letter-spacing: 0.1em;
}

.app-subtitle {
  margin: 0.5rem 0 0;
  color: #888;
  font-size: 0.9rem;
}

.main-container {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 1.5rem;
  padding: 1.5rem;
  max-width: 1600px;
  margin: 0 auto;
}

.left-panel {
  position: sticky;
  top: 1.5rem;
  height: fit-content;
}

.section {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(0, 255, 136, 0.1);
  border-radius: 8px;
  padding: 1.25rem;
  margin-bottom: 1.5rem;
  backdrop-filter: blur(10px);
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.section-title {
  font-size: 1rem;
  color: #00ff88;
  margin: 0;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.pattern-count {
  color: #666;
  font-size: 0.8rem;
}

.patterns-grid {
  display: grid;
  gap: 0.75rem;
}

.pattern-card {
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(0, 212, 255, 0.2);
  border-radius: 6px;
  padding: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.pattern-card:hover {
  border-color: rgba(0, 212, 255, 0.5);
  background: rgba(0, 212, 255, 0.1);
  transform: translateX(4px);
}

.pattern-name {
  color: #fff;
  font-weight: 600;
  margin-bottom: 0.25rem;
}

.pattern-desc {
  color: #888;
  font-size: 0.75rem;
  margin-bottom: 0.5rem;
}

.pattern-preview {
  color: #00d4ff;
  font-size: 0.7rem;
  font-family: 'Fira Code', monospace;
  opacity: 0.8;
  word-break: break-all;
}

.regex-input-wrapper {
  display: flex;
  align-items: center;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid rgba(0, 255, 136, 0.3);
  border-radius: 6px;
  padding: 0 0.75rem;
  transition: border-color 0.2s ease;
}

.regex-input-wrapper:focus-within {
  border-color: #00ff88;
  box-shadow: 0 0 10px rgba(0, 255, 136, 0.2);
}

.regex-delimiter {
  color: #00ff88;
  font-size: 1.1rem;
}

.regex-input {
  flex: 1;
  background: transparent;
  border: none;
  color: #fff;
  font-family: 'Fira Code', monospace;
  font-size: 1rem;
  padding: 0.75rem 0.5rem;
  outline: none;
}

.regex-input::placeholder {
  color: #555;
}

.flags-display {
  color: #ff6b6b;
  font-family: 'Fira Code', monospace;
  font-size: 0.9rem;
}

.flags-section {
  margin-top: 1rem;
}

.flags-label {
  color: #888;
  font-size: 0.85rem;
  margin-bottom: 0.5rem;
}

.flags-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.flag-item {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.5rem 0.75rem;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.flag-item:hover {
  border-color: rgba(0, 255, 136, 0.3);
}

.flag-item.active {
  background: rgba(0, 255, 136, 0.2);
  border-color: #00ff88;
}

.flag-item input {
  display: none;
}

.flag-char {
  color: #00ff88;
  font-weight: bold;
  font-size: 1rem;
}

.flag-desc {
  color: #888;
  font-size: 0.75rem;
}

.error-message {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1rem;
  padding: 0.75rem 1rem;
  background: rgba(255, 107, 107, 0.1);
  border: 1px solid rgba(255, 107, 107, 0.3);
  border-radius: 4px;
  color: #ff6b6b;
  font-size: 0.85rem;
  flex-wrap: wrap;
}

.error-message.timeout-error {
  background: rgba(255, 193, 7, 0.1);
  border-color: rgba(255, 193, 7, 0.3);
  color: #ffc107;
}

.timeout-hint {
  color: #666;
  font-size: 0.8rem;
}

.error-icon {
  font-size: 1rem;
}

.text-stats {
  color: #666;
  font-size: 0.8rem;
}

.text-stats span {
  margin-left: 1rem;
}

.text-input-container {
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid rgba(0, 255, 136, 0.3);
  border-radius: 6px;
  overflow: hidden;
}

.text-input {
  width: 100%;
  background: transparent;
  border: none;
  color: #fff;
  font-family: 'Fira Code', monospace;
  font-size: 0.95rem;
  padding: 1rem;
  resize: vertical;
  min-height: 200px;
  outline: none;
  line-height: 1.5;
}

.text-input::placeholder {
  color: #555;
}

.text-input:focus {
  background: rgba(0, 0, 0, 0.7);
}

.result-stats {
  display: flex;
  gap: 1.5rem;
}

.match-count,
.performance {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.stat-value {
  color: #00ff88;
  font-size: 1.25rem;
  font-weight: bold;
}

.stat-label {
  color: #888;
  font-size: 0.75rem;
  text-transform: uppercase;
}

.subsection-title {
  font-size: 0.85rem;
  color: #00d4ff;
  margin: 1rem 0 0.75rem;
  padding-bottom: 0.25rem;
  border-bottom: 1px solid rgba(0, 212, 255, 0.2);
}

.highlight-container {
  margin-top: 1rem;
}

.highlighted-text {
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid rgba(0, 212, 255, 0.3);
  border-radius: 6px;
  padding: 1rem;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: 'Fira Code', monospace;
  font-size: 0.9rem;
  line-height: 1.6;
  max-height: 300px;
  overflow-y: auto;
}

.match-highlight {
  background: linear-gradient(135deg, rgba(0, 255, 136, 0.3) 0%, rgba(0, 212, 255, 0.3) 100%);
  border: 1px solid #00ff88;
  border-radius: 2px;
  padding: 0.1em 0.2em;
  color: #fff;
  box-shadow: 0 0 5px rgba(0, 255, 136, 0.4);
}

.matches-list {
  margin-top: 1rem;
}

.match-item {
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(0, 255, 136, 0.2);
  border-radius: 6px;
  padding: 1rem;
  margin-bottom: 0.75rem;
}

.match-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.75rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.match-index {
  color: #00ff88;
  font-weight: bold;
  font-size: 0.9rem;
}

.match-position {
  color: #666;
  font-size: 0.8rem;
}

.match-full {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.match-label {
  color: #888;
  font-size: 0.85rem;
  min-width: 60px;
}

.match-value {
  background: rgba(0, 212, 255, 0.1);
  border: 1px solid rgba(0, 212, 255, 0.3);
  border-radius: 3px;
  padding: 0.25rem 0.5rem;
  color: #00d4ff;
  font-size: 0.85rem;
}

.match-groups {
  margin-top: 0.75rem;
}

.groups-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.group-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid rgba(255, 255, 255, 0.05);
  border-radius: 4px;
  padding: 0.5rem 0.75rem;
}

.group-name {
  color: #ff6b6b;
  font-size: 0.8rem;
  font-weight: 600;
}

.group-value {
  color: #fff;
  font-size: 0.8rem;
  word-break: break-all;
}

.no-matches {
  text-align: center;
  padding: 2rem;
  color: #555;
  font-size: 0.9rem;
}

@media (max-width: 1024px) {
  .main-container {
    grid-template-columns: 1fr;
  }

  .left-panel {
    position: static;
  }

  .patterns-grid {
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  }
  
  .processing-indicator {
    position: static;
    transform: none;
    margin-top: 1rem;
    justify-content: center;
  }
}

@media (max-width: 600px) {
  .app-title {
    font-size: 1.75rem;
  }

  .title-prefix,
  .title-suffix {
    font-size: 2rem;
  }

  .flags-grid {
    flex-direction: column;
  }

  .groups-grid {
    grid-template-columns: 1fr;
  }
}
</style>