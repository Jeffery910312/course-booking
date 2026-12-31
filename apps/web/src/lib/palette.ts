function hsl(hex: string) {
  const [r,g,b] = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255)
  const max = Math.max(r,g,b), min = Math.min(r,g,b), d = max-min, l = (max+min)/2
  const h = !d ? 0 : max === r ? (g-b)/d : max === g ? (b-r)/d+2 : (r-g)/d+4
  return [(h*60+360)%360, d ? d/(1-Math.abs(2*l-1))*100 : 0, l*100]
}
function rgb(h: number,s: number,l: number) {
  const chroma = (1-Math.abs(2*l/100-1))*s/100
  const x = chroma*(1-Math.abs((h/60)%2-1)), m = l/100-chroma/2
  const channels = [[chroma,x,0],[x,chroma,0],[0,chroma,x],[0,x,chroma],[x,0,chroma],[chroma,0,x]][Math.floor(h/60)]
  return '#' + channels.map(v => Math.round((v+m)*255).toString(16).padStart(2,'0')).join('')
}
function luminance(hex: string) {
  return [1,3,5].reduce((sum,i,j) => {
    const v = parseInt(hex.slice(i,i+2),16)/255
    return sum + [0.2126,0.7152,0.0722][j]*(v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
  },0)
}
const contrast = (a: string,b: string) => (Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05)
export function studioPalette(primary: string, accent: string, dark: boolean) {
  const [h,s,l] = hsl(primary), [ah,as] = hsl(accent)
  const tint = (sat: number,tone: number) => rgb(h,sat,tone)
  const color = (tone: number) => tint(Math.min(s,70),tone)
  const bg = tint(18,dark ? 9 : 97), surface = tint(19,dark ? 13 : 99)
  let green = dark ? color(Math.max(64,Math.min(l,81))) : primary
  if (contrast(green,surface) < 3) green = color(dark ? 69 : 45)
  const on = contrast(green,'#ffffff') >= 4.5 ? '#ffffff' : '#111714'
  if (contrast(green,on) < 4.5) green = color(dark ? 68 : 39)
  const onGreen = contrast(green,'#ffffff') >= 4.5 ? '#ffffff' : '#111714'
  let hover = color(dark ? 73 : onGreen === '#ffffff' ? Math.max(0,Math.min(hsl(green)[2]-4,37)) : 63)
  if (contrast(hover,onGreen) < 4.5) hover = green
  return {
    '--bg':bg,'--surface':surface,'--ink':tint(20,dark?94:16),'--muted':tint(11,dark?74:37),
    '--line':tint(13,dark?28:86),'--green':green,'--green-hover':hover,'--on-green':onGreen,
    '--accent-ink':color(dark?76:31),'--sage':tint(21,dark?20:93),'--sage-line':tint(22,dark?32:83),
    '--focus':rgb(ah,Math.max(30,Math.min(as,72)),dark?72:40),'--topbar-bg':bg+'f5','--bottom-nav-bg':surface+'f5',
    '--sidebar-bg':tint(20,dark?11:94),'--nav-hover':tint(22,dark?19:91),'--nav-selected':tint(26,dark?25:87),
    '--hero-bg':color(dark?25:29),'--hero-ink':'#ffffff','--hero-muted':tint(18,91),'--hero-icon':rgb(ah,Math.min(as,60),82),
    '--calendar-dot':color(dark?72:40),'--calendar-selected-line':color(dark?64:48),
    '--hover-line':color(dark?55:53),'--hover-surface':tint(20,dark?16:96)
  }
}
