import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';

interface TourStep {
  selector: string;
  title: string;
  body: string;
  tip?: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    selector: '[data-tour="open-video"]',
    title: '1. Video laden',
    body: 'Ziehe deine Aufnahme einfach per Drag & Drop ins Fenster oder wähle sie hier oben aus. Projekte werden automatisch im Hintergrund gespeichert.',
    tip: 'Auch .tafelcut-Projekte kannst du jederzeit wieder laden.',
  },
  {
    selector: '[data-tour="ai-analysis"]',
    title: '2. KI-Analyse & „Neu schneiden“',
    body: 'Klicke auf „KI-Analyse“, wähle deine Mikrofonspuren aus und lehne dich zurück. Nach der ersten Analyse wird „Neu schneiden“ aktiv – damit kannst du geänderte Regeln in Sekunden neu anwenden.',
  },
  {
    selector: '[data-tour="inspector-rules"]',
    title: '3. Spiel-Setting, Live-Presets & Pausen-Spiel',
    body: 'Rechts stellst du das Spiel ein und wechselst nach der Analyse sofort live zwischen Sanft, Ausgewogen und Straff – oder ziehst den Pausen-Spiel-Regler stufenlos von 0 bis 5 Sekunden.',
    tip: 'Tipp: Mit „Ab Playhead“ bleibt alles, was du schon geprüft hast, zu 100 % unangetastet.',
  },
  {
    selector: '[data-tour="timeline-view-mode"]',
    title: '4. CapCut Kompakt-Ansicht vs. Vollansicht',
    body: 'Im Kompakt-Modus zieht sich dein Video wie in CapCut automatisch zusammen – du siehst nur die behaltenen Clips und oben schlanke rote Schnitt-Pins.',
    tip: 'Ein Doppelklick auf einen roten Pin öffnet die Stelle sofort in der Vollansicht.',
  },
  {
    selector: '[data-tour="timeline"]',
    title: '5. Trimmen, manuell schneiden & Wellenform',
    body: 'Ziehe einfach an den blauen Kanten der Clips, um Schnitte länger oder kürzer zu machen. Mit B (Schere) oder I → O → Entf setzt du blitzschnell eigene Schnitte; mit S/M/L vergrößerst du die Wellenform.',
    tip: 'Cuts überlagern sich nie – nahe Cuts verbindest du bewusst per 🔗-Symbol.',
  },
  {
    selector: '[data-tour="review-cuts"]',
    title: '6. Schnitte prüfen (Prüf-Modus)',
    body: 'Bei langen Aufnahmen prüfst du im eigenen Prüf-Fenster gezielt alle Off-Topics & unsicheren Stellen mit einem Tastendruck (Enter = Passt, X = Behalten, F = Ins Geschnittene hören).',
  },
  {
    selector: '[data-tour="highlights-btn"]',
    title: '7. Automatisches Highlight-Video (≤ 60 s)',
    body: 'Die KI sucht dir die besten Momente für YouTube Shorts / TikTok (9:16 Hochformat mit geblurrtem Hintergrund & 2-Zeilen-Text) oder 16:9 heraus.',
  },
  {
    selector: '[data-tour="export-btn"]',
    title: '8. Export-Studio & Folgen-Splitting',
    body: 'Im Export-Studio teilst du deine Aufnahme organisch in fertige Folgen auf, siehst vorab die genaue Dateigröße und renderst per GPU knacksfrei in H.265 oder für CapCut.',
  },
];

interface SpotlightTourProps {
  open: boolean;
  onClose: () => void;
}

export function SpotlightTour({ open, onClose }: SpotlightTourProps) {
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!open) return;
    setStepIdx(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const step = TOUR_STEPS[stepIdx];
    const measure = () => {
      const el = document.querySelector(step.selector);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          setRect(r);
          return;
        }
      }
      setRect(null);
    };
    measure();
    window.addEventListener('resize', measure);
    const timer = window.setInterval(measure, 350);
    return () => {
      window.removeEventListener('resize', measure);
      window.clearInterval(timer);
    };
  }, [open, stepIdx]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (stepIdx + 1 < TOUR_STEPS.length) setStepIdx((i) => i + 1);
        else onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStepIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open, stepIdx]);

  if (!open) return null;

  const step = TOUR_STEPS[stepIdx];
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  // Smart tooltip placement that always stays inside viewport
  const cardWidth = 360;
  const cardEstHeight = 220;
  let cardLeft = Math.max(16, (window.innerWidth - cardWidth) / 2);
  let cardTop = Math.max(16, (window.innerHeight - cardEstHeight) / 2);

  if (rect) {
    const pad = 14;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow >= cardEstHeight + 24) {
      cardTop = rect.bottom + pad;
    } else if (spaceAbove >= cardEstHeight + 24) {
      cardTop = Math.max(16, rect.top - cardEstHeight - pad);
    } else {
      cardTop = Math.max(16, Math.min(window.innerHeight - cardEstHeight - 16, rect.top));
    }
    cardLeft = Math.max(
      16,
      Math.min(window.innerWidth - cardWidth - 16, rect.left + rect.width / 2 - cardWidth / 2)
    );
  }

  return (
    <div className="fixed inset-0 z-[60] pointer-events-auto">
      {/* Backdrop or Spotlight Cutout */}
      {rect ? (
        <div
          style={{
            position: 'fixed',
            left: Math.max(4, rect.left - 6),
            top: Math.max(4, rect.top - 6),
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: '0 0 0 9999px rgba(7, 9, 14, 0.78)',
          }}
          className="rounded-lg border-2 border-sky-400 pointer-events-none transition-all duration-200"
        />
      ) : (
        <div className="fixed inset-0 bg-[#07090e]/80 backdrop-blur-[1px]" />
      )}

      {/* Floating Tour Card */}
      <div
        style={{ left: cardLeft, top: cardTop, width: cardWidth }}
        className="fixed rounded-xl bg-[#151a26] border border-sky-500/55 shadow-2xl overflow-hidden text-xs transition-all duration-200"
      >
        <div className="px-4 py-3 bg-sky-950/40 border-b border-sky-500/25 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="font-semibold text-sky-100">{step.title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Tour schließen"
            className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-4 py-3 space-y-2.5">
          <p className="text-slate-200 leading-relaxed">{step.body}</p>
          {step.tip && (
            <div className="px-2.5 py-1.5 rounded bg-sky-500/10 border border-sky-500/25 text-[11px] text-sky-200">
              {step.tip}
            </div>
          )}

          {/* Step Dots */}
          <div className="flex items-center justify-between pt-1">
            <div className="flex items-center gap-1">
              {TOUR_STEPS.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setStepIdx(idx)}
                  aria-label={`Schritt ${idx + 1}`}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    idx === stepIdx ? 'w-5 bg-sky-400' : 'w-1.5 bg-slate-600 hover:bg-slate-400'
                  }`}
                />
              ))}
            </div>
            <span className="font-mono text-[10px] text-slate-400">
              {stepIdx + 1} / {TOUR_STEPS.length}
            </span>
          </div>
        </div>

        <div className="px-4 py-2.5 bg-[#10141e] border-t border-[#262e42] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            Überspringen
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={stepIdx === 0}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              className="h-7 px-2.5 rounded bg-[#1d2230] hover:bg-[#272e40] disabled:opacity-35 border border-[#30374a] text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Zurück
            </button>
            <button
              type="button"
              onClick={() => {
                if (isLast) onClose();
                else setStepIdx((i) => i + 1);
              }}
              className="h-7 px-3 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <span>{isLast ? 'Los geht’s!' : 'Weiter'}</span>
              {!isLast && <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
