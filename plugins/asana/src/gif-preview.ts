export async function createGifPreview({ bytes, name, signal, labels, icons }: {
  bytes: Uint8Array<ArrayBuffer>
  name: string
  signal: AbortSignal
  labels: { play: string; pause: string; position: string }
  icons: { play: SVGSVGElement; pause: SVGSVGElement }
}): Promise<HTMLElement | null> {
  if (signal.aborted || typeof ImageDecoder === 'undefined') return null

  const canvas = document.createElement('canvas')
  canvas.className = 'attachment-full'
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', name)
  const context = canvas.getContext('2d')
  if (!context) return null

  const preview = document.createElement('div')
  preview.className = 'gif-preview'
  const controls = document.createElement('div')
  controls.className = 'gif-preview-controls'
  const play = document.createElement('button')
  play.className = 'icon-button'
  play.type = 'button'
  const position = document.createElement('input')
  position.type = 'range'
  position.min = '1'
  position.value = '1'
  position.setAttribute('aria-label', labels.position)
  const count = document.createElement('span')
  count.setAttribute('aria-hidden', 'true')
  controls.append(play, position, count)
  preview.append(canvas, controls)

  try {
    const decoder = new ImageDecoder({ type: 'image/gif', data: bytes })
    let timer: number | undefined
    let closed = false
    function close(): void {
      if (closed) return
      closed = true
      window.clearTimeout(timer)
      signal.removeEventListener('abort', close)
      decoder.close()
    }
    signal.addEventListener('abort', close, { once: true })

    try {
      await Promise.all([decoder.tracks.ready, decoder.completed])
      const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0
      if (closed || frameCount <= 1) {
        close()
        return null
      }
      position.max = String(frameCount)

      let playing = false
      let decoding = false
      let scrubPointer: number | undefined
      let requestedFrame = 0
      let renderedFrame = -1
      let frameDelayMs = 100

      function schedulePlayback(): void {
        if (closed || !playing || decoding || scrubPointer !== undefined || timer !== undefined) return
        timer = window.setTimeout(() => {
          timer = undefined
          requestedFrame = (renderedFrame + 1) % frameCount
          void renderRequestedFrame()
        }, frameDelayMs)
      }

      function clearPlaybackTimer() {
        window.clearTimeout(timer)
        timer = undefined
      }

      const renderRequestedFrame = async (): Promise<void> => {
        if (closed || decoding) return
        decoding = true
        try {
          while (!closed && renderedFrame !== requestedFrame) {
            const frameIndex = requestedFrame
            const { image } = await decoder.decode({ frameIndex })
            try {
              if (closed || frameIndex !== requestedFrame) continue
              if (canvas.width !== image.displayWidth) canvas.width = image.displayWidth
              if (canvas.height !== image.displayHeight) canvas.height = image.displayHeight
              context.clearRect(0, 0, canvas.width, canvas.height)
              context.drawImage(image, 0, 0)
              renderedFrame = frameIndex
              position.value = String(frameIndex + 1)
              count.textContent = `${frameIndex + 1} / ${frameCount}`
              const durationMs = (image.duration ?? 0) / 1000
              // GIF delays of 0 or 10 ms use the browser's 100 ms default.
              frameDelayMs = durationMs <= 10 ? 100 : durationMs
            } finally {
              image.close()
            }
          }
        } catch {
          close()
          play.disabled = true
          position.disabled = true
        } finally {
          decoding = false
        }
        schedulePlayback()
      }

      function setPlaying(value: boolean) {
        playing = value
        clearPlaybackTimer()
        const action = value ? 'pause' : 'play'
        play.replaceChildren(icons[action])
        play.setAttribute('aria-label', labels[action])
        play.title = labels[action]
      }

      setPlaying(false)
      play.addEventListener('click', () => {
        setPlaying(!playing)
        schedulePlayback()
      })
      position.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return
        scrubPointer = event.pointerId
        clearPlaybackTimer()
      })
      function finishScrub(event: PointerEvent) {
        if (scrubPointer !== event.pointerId) return
        scrubPointer = undefined
        schedulePlayback()
      }
      window.addEventListener('pointerup', finishScrub, { capture: true, signal })
      window.addEventListener('pointercancel', finishScrub, { capture: true, signal })
      position.addEventListener('input', () => {
        clearPlaybackTimer()
        requestedFrame = position.valueAsNumber - 1
        void renderRequestedFrame()
      })

      await renderRequestedFrame()
      return closed ? null : preview
    } catch {
      close()
      return null
    }
  } catch {
    return null
  }
}
