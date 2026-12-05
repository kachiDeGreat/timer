import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import type { TimerState } from '../types/timer';
import { resolveStageColor } from '../types/timer';
import { formatTime, formatNegativeTime, hasValidTimerLabel } from '../utils/time';

interface ProjectorDisplayProps {
  state: TimerState;
  isPreview?: boolean;
  onPreviewClick?: () => void;
}

function formatDeviceClock(date: Date, is24: boolean): { time: string; period?: string } {
  if (is24) {
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    return { time: `${h}:${m}` };
  } else {
    let hours = date.getHours();
    const period = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const h = String(hours); // No leading zero on 12-hour clock (e.g. 3:06 instead of 03:06)
    const m = String(date.getMinutes()).padStart(2, '0');
    return { time: `${h}:${m}`, period };
  }
}

type StageDisplayContent =
  | { type: 'timeup'; text: 'TIME UP' }
  | { type: 'conclude'; text: 'PLEASE SUMMARIZE' }
  | { type: 'marquee'; text: string }
  | { type: 'overtime'; text: string; hasHours: boolean }
  | { type: 'clock'; timeStr: string; period?: string }
  | { type: 'countdown'; text: string; hasHours: boolean };

interface MarqueeMetrics {
  fontSize: number;
  repeatCount: number;
}

export const ProjectorDisplay: React.FC<ProjectorDisplayProps> = ({
  state,
  isPreview = false,
  onPreviewClick,
}) => {
  const { remainingSeconds, status, colorScheme, finishedAt } = state;
  const [now, setNow] = useState<number>(Date.now());
  const [dynamicFontSize, setDynamicFontSize] = useState<number | null>(null);
  const [marqueeMetrics, setMarqueeMetrics] = useState<MarqueeMetrics | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const marqueeTrackRef = useRef<HTMLDivElement>(null);
  const marqueeHalfRef = useRef<HTMLDivElement>(null);
  const marqueeOffsetRef = useRef<number>(0);
  const marqueeSpeedRef = useRef<number>(Math.max(1, Math.min(10, state.timeUpScrollSpeed || 5)));
  marqueeSpeedRef.current = Math.max(1, Math.min(10, state.timeUpScrollSpeed || 5));

  const isClockIdle = status === 'idle' && remainingSeconds === 0 && state.idleDisplayMode === 'clock';
  const isMarqueeFinished =
    status === 'finished' &&
    (state.timeUpDisplayMode === 'marquee-default' ||
      state.timeUpDisplayMode === 'marquee-custom' ||
      state.timeUpDisplayMode === 'marquee-upnext');
  const isAlerting = Boolean(
    state.upNextAlertUntil &&
    now < state.upNextAlertUntil &&
    hasValidTimerLabel(state.upNextAlertTitle)
  );

  useEffect(() => {
    // Skip 200ms re-render polling during marquee mode so scrolling stays 100% silky smooth
    if ((status !== 'finished' || isMarqueeFinished) && !isAlerting && !isClockIdle) return;

    setNow(Date.now());
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 200);

    return () => clearInterval(interval);
  }, [status, isMarqueeFinished, isAlerting, isClockIdle]);

  // 5-second prominent UP NEXT stage alert (Only if timer has a valid user-assigned label!)
  const isUpNextActive =
    Boolean(
      state.upNextAlertUntil &&
      now < state.upNextAlertUntil &&
      hasValidTimerLabel(state.upNextAlertTitle)
    ) && !state.isBlackout;

  // Cue banner rendering
  let cueBannerNode: React.ReactNode = null;
  if (isUpNextActive) {
    let clockLabel = 'COUNTDOWN:';
    let clockVal = formatTime(remainingSeconds).text;

    if (status === 'finished') {
      const finishBase = finishedAt || state.lastUpdated || now;
      const elapsedSecs = Math.max(0, Math.floor((now - finishBase) / 1000));
      if (elapsedSecs < 10) {
        clockLabel = 'STATUS:';
        clockVal = 'TIME UP';
      } else {
        const { text: formattedNegative } = formatNegativeTime(elapsedSecs + 1);
        clockLabel = 'OVERTIME:';
        clockVal = formattedNegative;
      }
    }

    cueBannerNode = (
      <div className="drift-stage-banner cue-active smooth-fade-in">
        {/* Multi-shade Red Drift Ribbons */}
        <div className="drift-layer drift-layer-deep" />
        <div className="drift-layer drift-layer-crimson" />
        <div className="drift-layer drift-layer-scarlet" />
        <div className="drift-layer drift-layer-sheen" />

        {/* Drifting Content */}
        <div className="drift-content">
          <div className="drift-badge">
            <span className="drift-badge-text">UP NEXT</span>
          </div>
          <div className="drift-title">{state.upNextAlertTitle}</div>
          <div className="drift-clock-pill">
            <span className="drift-clock-label">{clockLabel}</span>
            <span className="drift-clock-val">{clockVal}</span>
          </div>
        </div>
      </div>
    );
  }

  // Determine active display content
  let content: StageDisplayContent;
  if (status === 'finished') {
    const timeUpMode = state.timeUpDisplayMode || 'overtime';
    if (timeUpMode === 'marquee-default') {
      content = { type: 'marquee', text: 'TIME UP, PLEASE SUMMARIZE' };
    } else if (timeUpMode === 'marquee-custom') {
      const customText = (state.timeUpCustomMessage || '').trim() || 'TIME UP, PLEASE SUMMARIZE';
      content = { type: 'marquee', text: customText };
    } else if (timeUpMode === 'marquee-upnext') {
      const queue = state.timerQueue || [];
      const activeIndex = queue.findIndex((item) => item.id === state.activeQueueItemId);
      const nextQueueItem =
        activeIndex >= 0 && activeIndex < queue.length - 1
          ? queue[activeIndex + 1]
          : activeIndex === -1 && queue.length > 0
          ? queue[0]
          : null;
      const upNextText =
        nextQueueItem && hasValidTimerLabel(nextQueueItem.title)
          ? `TIME UP, UP NEXT: ${nextQueueItem.title.trim()}`
          : 'TIME UP, PLEASE SUMMARIZE';
      content = { type: 'marquee', text: upNextText };
    } else {
      const finishBase = finishedAt || state.lastUpdated || now;
      const elapsedSecs = Math.max(0, Math.floor((now - finishBase) / 1000));

      if (elapsedSecs < 5) {
        content = { type: 'timeup', text: 'TIME UP' };
      } else if (elapsedSecs < 10) {
        content = { type: 'conclude', text: 'PLEASE SUMMARIZE' };
      } else {
        const currentOvertimeSecs = elapsedSecs + 1;
        const isIntervalTimeUp =
          currentOvertimeSecs >= 20 &&
          (currentOvertimeSecs % 10 === 0 || currentOvertimeSecs % 10 === 1);

        if (isIntervalTimeUp) {
          content = { type: 'timeup', text: 'TIME UP' };
        } else {
          const { text: formattedNegative, hasHours } = formatNegativeTime(currentOvertimeSecs);
          content = { type: 'overtime', text: formattedNegative, hasHours };
        }
      }
    }
  } else if (isClockIdle) {
    const { time: clockTimeStr, period: clockPeriod } = formatDeviceClock(
      new Date(now),
      Boolean(state.clockFormat24)
    );
    content = { type: 'clock', timeStr: clockTimeStr, period: clockPeriod };
  } else {
    const { text: formattedTime, hasHours } = formatTime(remainingSeconds);
    content = { type: 'countdown', text: formattedTime, hasHours };
  }

  // Resolve active digit color (turns bright warning yellow when <= 25% of timer duration remains)
  const resolvedDigitColor = resolveStageColor(colorScheme);
  const baseDuration = Math.max(state.totalSeconds || 0, state.initialDurationSeconds || 0);
  const warningThreshold = Math.ceil(baseDuration * 0.25);
  const isWarningZone =
    (status === 'running' || status === 'paused') &&
    baseDuration > 0 &&
    remainingSeconds > 0 &&
    remainingSeconds <= warningThreshold;
  const countdownDigitColor = isWarningZone ? '#facc15' : resolvedDigitColor;

  // Measure and scale typography to fill external display width and height to maximum safe bounds
  const measureAndScale = () => {
    if (state.isBlackout) return;
    const container = containerRef.current;
    const ruler = rulerRef.current;
    if (!container || !ruler) return;

    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;
    if (containerWidth <= 0 || containerHeight <= 0) return;

    const rulerRect = ruler.getBoundingClientRect();
    const rulerWidth = rulerRect.width || ruler.offsetWidth;
    const rulerHeight = rulerRect.height || ruler.offsetHeight;
    if (rulerWidth <= 0 || rulerHeight <= 0) return;

    // Special full-height dynamic sizing for horizontal news-ticker marquee
    if (content.type === 'marquee') {
      const fillHeightFactor = isUpNextActive ? 0.44 : 0.68;
      const availableHeight = containerHeight * fillHeightFactor;
      const scaleH = availableHeight / rulerHeight;
      const calculatedPx = Math.max(12, Math.floor(100 * scaleH));

      const scaledItemWidth = Math.max(1, rulerWidth * (calculatedPx / 100));
      // Repeat enough copies in each half-track so the half-track always spans at least 115% of viewport width
      const repeatCount = Math.max(1, Math.min(20, Math.ceil((containerWidth * 1.15) / scaledItemWidth)));

      setMarqueeMetrics((prev) => {
        if (
          prev &&
          Math.abs(prev.fontSize - calculatedPx) <= 1 &&
          prev.repeatCount === repeatCount
        ) {
          return prev;
        }
        return { fontSize: calculatedPx, repeatCount };
      });
      return;
    }

    // Fill up to 92% of display width (leaves 4% safe bezel margin on each side)
    const fillWidthFactor = 0.92;
    // Fill up to 74% of display height (or 52% when UP NEXT cue banner is showing, 80% for conclude prompt)
    const fillHeightFactor = isUpNextActive ? 0.52 : (content.type === 'conclude' ? 0.80 : 0.74);

    const availableWidth = containerWidth * fillWidthFactor;
    const availableHeight = containerHeight * fillHeightFactor;

    const scaleW = availableWidth / rulerWidth;
    const scaleH = availableHeight / rulerHeight;
    const optimalScale = Math.min(scaleW, scaleH);
    const calculatedPx = Math.floor(100 * optimalScale);

    if (calculatedPx > 8) {
      setDynamicFontSize((prev) => {
        if (prev !== null && Math.abs(prev - calculatedPx) <= 1) return prev;
        return calculatedPx;
      });
    }
  };

  const measureAndScaleRef = useRef(measureAndScale);
  measureAndScaleRef.current = measureAndScale;

  const contentKey = `${state.isBlackout}_${content.type}_${'timeStr' in content ? content.timeStr + (content.period || '') : content.text}_${isUpNextActive}`;

  useLayoutEffect(() => {
    measureAndScaleRef.current();
  }, [contentKey, isUpNextActive, state.isBlackout]);

  // Smooth 60fps/120fps requestAnimationFrame news-ticker loop (zero CSS restart glitches, exact pixel seam wrap)
  useEffect(() => {
    if (content.type !== 'marquee' || state.isBlackout) {
      marqueeOffsetRef.current = 0;
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();

    const step = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0, (nowMs - lastTime) / 1000));
      lastTime = nowMs;

      const track = marqueeTrackRef.current;
      const half = marqueeHalfRef.current;
      const container = containerRef.current;

      if (track && half && container) {
        const halfWidth = half.getBoundingClientRect().width;
        const containerWidth = container.clientWidth;
        if (halfWidth > 0 && containerWidth > 0) {
          const speed = marqueeSpeedRef.current;
          const pxPerSec = Math.max(25, containerWidth * (0.1 + (speed - 1) * 0.05));
          marqueeOffsetRef.current = (marqueeOffsetRef.current + pxPerSec * dt) % halfWidth;
          track.style.transform = `translate3d(${-marqueeOffsetRef.current}px, 0, 0)`;
        }
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      if (marqueeTrackRef.current) {
        marqueeTrackRef.current.style.transform = '';
      }
    };
  }, [content.type, state.isBlackout]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const runMeasure = () => measureAndScaleRef.current();
    runMeasure();

    const ro = new ResizeObserver(runMeasure);
    ro.observe(container);

    window.addEventListener('resize', runMeasure);

    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.ready.then(runMeasure);
    }

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', runMeasure);
    };
  }, [isUpNextActive]);

  const rulerStyle: React.CSSProperties = {
    position: 'absolute',
    visibility: 'hidden',
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
    top: -9999,
    left: -9999,
    fontSize: '100px',
    lineHeight: content.type === 'clock' || content.type === 'marquee' ? 1 : 0.9,
    fontFamily: 'var(--font-family)',
    fontWeight: 950,
    letterSpacing:
      content.type === 'marquee'
        ? '0.02em'
        : content.type === 'conclude'
        ? '0.02em'
        : content.type === 'clock'
        ? '-0.03em'
        : '-0.04em',
    textTransform: content.type === 'marquee' ? 'uppercase' : undefined,
    fontVariantNumeric: 'tabular-nums',
    display: 'inline-flex',
    alignItems: 'baseline',
  };

  // Render the active stage content (unique keys prevent DOM/style reuse between marquee and static modes)
  let mainVisualNode: React.ReactNode;
  if (content.type === 'timeup') {
    mainVisualNode = (
      <div key="stage-timeup" className="timeup-container">
        <div
          className="timeup-text"
          style={{ fontSize: dynamicFontSize ? `${dynamicFontSize}px` : undefined }}
        >
          {content.text}
        </div>
      </div>
    );
  } else if (content.type === 'conclude') {
    mainVisualNode = (
      <div key="stage-conclude" className="timeup-container">
        <div
          className="conclude-text"
          style={{ fontSize: dynamicFontSize ? `${dynamicFontSize}px` : undefined }}
        >
          <span className="conclude-line-top">PLEASE</span>
          <span className="conclude-line-bottom">SUMMARIZE</span>
        </div>
      </div>
    );
  } else if (content.type === 'marquee') {
    const copies = marqueeMetrics?.repeatCount || 2;
    const items = Array.from({ length: copies });
    mainVisualNode = (
      <div key="stage-marquee" className="timeup-container timeup-marquee-viewport">
        <div
          ref={marqueeTrackRef}
          className="timeup-marquee-track"
          style={{
            fontSize: marqueeMetrics ? `${marqueeMetrics.fontSize}px` : undefined,
          }}
        >
          <div ref={marqueeHalfRef} className="timeup-marquee-half">
            {items.map((_, idx) => (
              <span key={`m1-${idx}`} className="timeup-marquee-item">
                <span>{content.text}</span>
                <span className="timeup-marquee-sep" aria-hidden="true">•</span>
              </span>
            ))}
          </div>
          <div className="timeup-marquee-half" aria-hidden="true">
            {items.map((_, idx) => (
              <span key={`m2-${idx}`} className="timeup-marquee-item">
                <span>{content.text}</span>
                <span className="timeup-marquee-sep" aria-hidden="true">•</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  } else if (content.type === 'overtime') {
    mainVisualNode = (
      <div key="stage-overtime" className="stage-digits-container">
        <div
          className={`stage-digits is-negative ${content.hasHours ? 'has-hours' : ''}`}
          style={{
            fontSize: dynamicFontSize ? `${dynamicFontSize}px` : undefined,
          }}
        >
          {content.text}
        </div>
      </div>
    );
  } else if (content.type === 'clock') {
    mainVisualNode = (
      <div key="stage-clock" className="stage-digits-container">
        <div
          className={`stage-digits is-clock-digits ${content.period ? 'has-period' : 'is-24h'}`}
          style={{
            fontSize: dynamicFontSize ? `${dynamicFontSize}px` : undefined,
            color: resolvedDigitColor,
          }}
        >
          <span className="clock-digits-time">{content.timeStr}</span>
          {content.period && <span className="clock-period-tag">{content.period}</span>}
        </div>
      </div>
    );
  } else {
    mainVisualNode = (
      <div key="stage-countdown" className="stage-digits-container">
        <div
          className={`stage-digits ${content.hasHours ? 'has-hours' : ''} ${isWarningZone ? 'is-warning-yellow' : ''}`}
          style={{
            fontSize: dynamicFontSize ? `${dynamicFontSize}px` : undefined,
            color: countdownDigitColor,
          }}
        >
          {content.text}
        </div>
      </div>
    );
  }

  const rootClassNames = [
    'stage-screen-root',
    status === 'finished' ? 'status-finished' : '',
    content.type === 'clock' ? 'is-device-clock' : '',
    isPreview ? 'is-preview' : 'is-projector-window',
  ]
    .filter(Boolean)
    .join(' ');

  if (state.isBlackout) {
    return (
      <div
        ref={containerRef}
        className={`stage-screen-root is-blackout ${
          isPreview ? 'is-preview' : 'is-projector-window'
        }`}
        onClick={isPreview ? onPreviewClick : undefined}
      >
        {isPreview && (
          <div className="blackout-preview-indicator">
            <span className="blackout-title">SCREEN BLACKOUT</span>
            <span className="blackout-sub">TV output is currently blank</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={rootClassNames}
      onClick={isPreview ? onPreviewClick : undefined}
      title={isPreview ? (content.type === 'clock' ? 'Device Clock' : 'Click to toggle timer') : undefined}
    >
      {mainVisualNode}
      {cueBannerNode}

      {/* Hidden DOM measurement ruler for dynamic external display fill calculation */}
      <div ref={rulerRef} style={rulerStyle} aria-hidden="true">
        {content.type === 'clock' ? (
          <>
            <span className="clock-digits-time">{content.timeStr}</span>
            {content.period && (
              <span
                className="clock-period-tag"
                style={{
                  fontSize: '0.35em',
                  fontWeight: 900,
                  marginLeft: '0.28em',
                  textTransform: 'uppercase',
                  lineHeight: 1,
                  verticalAlign: 'baseline',
                }}
              >
                {content.period}
              </span>
            )}
          </>
        ) : content.type === 'conclude' ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 0.92, textAlign: 'center' }}>
            <span style={{ whiteSpace: 'nowrap', letterSpacing: '0.06em' }}>PLEASE</span>
            <span style={{ whiteSpace: 'nowrap', letterSpacing: '-0.02em' }}>SUMMARIZE</span>
          </div>
        ) : content.type === 'marquee' ? (
          <span className="timeup-marquee-item" style={{ display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
            <span>{content.text}</span>
            <span className="timeup-marquee-sep" style={{ margin: '0 0.55em', opacity: 0.7 }}>•</span>
          </span>
        ) : (
          <span>{content.text}</span>
        )}
      </div>
    </div>
  );
};
