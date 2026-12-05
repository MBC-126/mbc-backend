import {AnimatePresence, motion} from 'motion/react';
import icons from './icons.json';

export const spring = {type: 'spring', stiffness: 420, damping: 34};
export const softSpring = {type: 'spring', stiffness: 260, damping: 30};

// The app's Phosphor icons, regular (r) or fill (f).
export function Icon({name, fill = false, size = 20, className = ''}) {
  const paths = icons[name]?.[fill ? 'f' : 'r'] || icons[name]?.r || [];
  return <svg viewBox="0 0 256 256" width={size} height={size} aria-hidden="true" className={'icon ' + className}>
    {paths.map((d, i) => <path key={i} d={d}/>)}
  </svg>;
}

// Large touch switch with a springy knob.
export function Toggle({label, hint, checked, onChange, disabled}) {
  return <label className={'flex items-center justify-between gap-4 py-3 ' + (disabled ? 'opacity-50' : 'cursor-pointer')}>
    <span><span className="block text-[15px] font-semibold text-app-text">{label}</span>{hint && <span className="block text-[13px] text-app-text3">{hint}</span>}</span>
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
      className={'relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors ' + (checked ? 'bg-app-success' : 'bg-app-border')}>
      <motion.span layout transition={spring} className="absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,.2)]"
        animate={{left: checked ? 22 : 2}}/>
    </button>
  </label>;
}

export function Field({label, children, hint}) {
  return <label className="block">
    <span className="mb-1.5 block text-[13px] font-semibold text-app-text2">{label}</span>
    {children}
    {hint && <span className="mt-1 block text-[12px] text-app-text3">{hint}</span>}
  </label>;
}
export const inputClass = 'w-full rounded-2xl border border-app-border bg-app-surface2 px-3.5 py-3 text-[15px] text-app-text outline-none transition focus:border-app-primary focus:bg-white focus:ring-4 focus:ring-app-primary/10';

// Toasts in the manner of Sonner, without injected styles (the page forbids them).
export function Toasts({items}) {
  return <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
    <AnimatePresence initial={false}>
      {items.map(t => <motion.div key={t.id} layout initial={{opacity: 0, y: 16, scale: .96}} animate={{opacity: 1, y: 0, scale: 1}} exit={{opacity: 0, y: 8, scale: .96}}
        transition={spring} className="flex items-center gap-2.5 rounded-2xl bg-app-text px-4 py-3 text-[14px] font-semibold text-white shadow-2xl">
        <Icon name={t.tone === 'error' ? 'Warning' : 'CheckCircle'} fill size={20} className={t.tone === 'error' ? 'text-red-300' : 'text-emerald-300'}/>
        {t.text}
      </motion.div>)}
    </AnimatePresence>
  </div>;
}
