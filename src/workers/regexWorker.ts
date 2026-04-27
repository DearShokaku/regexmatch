interface RegexRequest {
  id: string
  pattern: string
  flags: string
  text: string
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

interface RegexResponse {
  id: string
  success: boolean
  error?: string
  results?: MatchResult[]
  totalMatches?: number
  executionTime?: number
}

let isProcessing = false

self.onmessage = function (e: MessageEvent<RegexRequest>) {
  const { id, pattern, flags, text } = e.data
  
  if (isProcessing) {
    self.postMessage({
      id,
      success: false,
      error: 'Worker is busy with another task'
    } as RegexResponse)
    return
  }

  isProcessing = true

  const startTime = performance.now()
  let results: MatchResult[] = []
  let totalMatches = 0
  let errorMessage: string | undefined

  try {
    const regex = new RegExp(pattern, flags)
    let match: RegExpExecArray | null
    let count = 0

    if (flags.includes('g')) {
      while ((match = regex.exec(text)) !== null) {
        count++
        
        const groups: MatchGroup[] = []
        
        if (match.groups) {
          for (const [name, value] of Object.entries(match.groups)) {
            if (value !== undefined) {
              groups.push({ 
                name, 
                value, 
                index: match.index + match[0].indexOf(value) 
              })
            }
          }
        }
        
        for (let i = 1; i < match.length; i++) {
          if (match[i] !== undefined) {
            const existingGroup = groups.find(
              g => g.value === match[i] && g.index === match.index + match[0].indexOf(match[i])
            )
            if (!existingGroup) {
              groups.push({ 
                name: `$${i}`, 
                value: match[i], 
                index: match.index + match[0].indexOf(match[i]) 
              })
            }
          }
        }

        results.push({
          fullMatch: match[0],
          index: match.index,
          groups
        })

        if (match[0].length === 0) {
          regex.lastIndex++
        }

        if (count > 10000) break
      }
    } else {
      match = regex.exec(text)
      if (match) {
        count = 1
        
        const groups: MatchGroup[] = []
        
        if (match.groups) {
          for (const [name, value] of Object.entries(match.groups)) {
            if (value !== undefined) {
              groups.push({ 
                name, 
                value, 
                index: match.index + match[0].indexOf(value) 
              })
            }
          }
        }
        
        for (let i = 1; i < match.length; i++) {
          if (match[i] !== undefined) {
            const existingGroup = groups.find(
              g => g.value === match[i] && g.index === match.index + match[0].indexOf(match[i])
            )
            if (!existingGroup) {
              groups.push({ 
                name: `$${i}`, 
                value: match[i], 
                index: match.index + match[0].indexOf(match[i]) 
              })
            }
          }
        }

        results.push({
          fullMatch: match[0],
          index: match.index,
          groups
        })
      }
    }

    totalMatches = count

  } catch (error) {
    if (error instanceof Error) {
      errorMessage = error.message
    } else {
      errorMessage = '正则表达式语法错误'
    }
  } finally {
    isProcessing = false
  }

  const endTime = performance.now()
  
  if (errorMessage) {
    self.postMessage({
      id,
      success: false,
      error: errorMessage,
      executionTime: endTime - startTime
    } as RegexResponse)
  } else {
    self.postMessage({
      id,
      success: true,
      results,
      totalMatches,
      executionTime: endTime - startTime
    } as RegexResponse)
  }
}
