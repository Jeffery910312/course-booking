type Cue = 'success' | 'repeat' | 'error'
let context: AudioContext | undefined
export function prepareCheckinSound() {
  try {
    const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context || navigator.userActivation?.hasBeenActive === false) return
    context ??= new Context()
    if (context.state === 'suspended') void context.resume().catch(() => {})
  } catch { /* Scanning remains available without audio. */ }
}
export function playCheckinSound(cue: Cue) {
  const audio = context
  if (!audio || audio.state !== 'running') return
  try {
    const now = audio.currentTime
    const notes = { success:[880,1175], repeat:[660], error:[320,240] }[cue]
    notes.forEach((frequency,index) => {
      const start = now + index*.13
      const oscillator = audio.createOscillator(), volume = audio.createGain()
      oscillator.frequency.value = frequency
      volume.gain.setValueAtTime(0,start)
      volume.gain.linearRampToValueAtTime(.12,start + .012)
      volume.gain.exponentialRampToValueAtTime(.001,start + .105)
      oscillator.connect(volume)
      volume.connect(audio.destination)
      oscillator.onended = () => { oscillator.disconnect(); volume.disconnect() }
      oscillator.start(start)
      oscillator.stop(start + .115)
    })
  } catch { /* Audio device changes do not interrupt scanning. */ }
}
