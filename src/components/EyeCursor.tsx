/**
 * EyeCursor
 * Renders the calibrated gaze or head tracking pointer on the screen.
 * Displays:
 * - Magnetic target snapping coordinates
 * - Vibrant Blue Gaze Selection Ring (#0088FF) directly on cursor
 * - Confidence state indicators & blink rejection
 */

import React, { useEffect, useRef, useState } from 'react';
import { GazePrediction, UserAccessibilitySettings } from '../types/tracking';
import { SelectionManager } from '../interaction/SelectionManager';
import { DwellProgressUpdate } from '../interaction/DwellEngine';

interface EyeCursorProps {
  prediction: GazePrediction | null;
  mode: 'eye' | 'head';
  isResting: boolean;
  isPaused: boolean;
  grid?: UserAccessibilitySettings['gazeGrid'];
  anchor?: boolean;
  debugGrid?: boolean;
}

export const EyeCursor: React.FC<EyeCursorProps> = ({
  prediction,
  mode: _mode,
  isResting,
  isPaused,
  grid = 'adaptive',
  anchor = false,
  debugGrid = false,
}) => {
  const [dwellProgress, setDwellProgress] = useState(0);
  const heldCell = useRef<{col:number; row:number; layout:string}>();

  useEffect(() => {
    const dwellEngine = SelectionManager.getInstance().getDwellEngine();
    const unsub = dwellEngine.subscribe((update: DwellProgressUpdate) => {
      setDwellProgress(update.progress);
    });
    return () => unsub();
  }, []);

  if (isResting || isPaused || !prediction) {
    heldCell.current = undefined;
    return null;
  }

  const { filteredX, filteredY, confidence } = prediction;
  const isReliable = confidence.isReliable;

  // Reject rendering if coordinates are out of bounds
  if (confidence.isOutOfBounds || filteredX < -20 || filteredY < -20) {
    return null;
  }

  // Check if magnetic target snapping is currently attracting the cursor
  const snappedPoint = SelectionManager.getInstance().getSnappedGazePoint();
  const [cols,rows] = (grid === 'adaptive' ? '3x2' : grid).split('x').map(Number);
  const w = window.innerWidth / cols, h = window.innerHeight / rows;
  const layout = `${grid}/${w}/${h}`;
  const reliable = isReliable && document.hasFocus() && !document.hidden;
  if (!reliable) heldCell.current = undefined;
  else {
    const previous = heldCell.current;
    const margin = 12 + (1 - Math.max(0,Math.min(1,confidence.confidence))) * 16;
    if (!previous || previous.layout !== layout ||
      filteredX < previous.col*w-margin || filteredX >= (previous.col+1)*w+margin ||
      filteredY < previous.row*h-margin || filteredY >= (previous.row+1)*h+margin) {
      heldCell.current = { layout,col:Math.max(0,Math.min(cols-1,Math.floor(filteredX/w))),
        row:Math.max(0,Math.min(rows-1,Math.floor(filteredY/h))) };
    }
  }
  const rect = reliable && grid === 'adaptive' ? SelectionManager.getInstance().getActiveHoveredTarget()?.element?.getBoundingClientRect() : undefined;
  const cell = heldCell.current;
  const renderX = anchor && rect ? rect.left+rect.width/2 : anchor && cell ? (cell.col+.5)*w : snappedPoint?.x ?? filteredX;
  const renderY = anchor && rect ? rect.top+rect.height/2 : anchor && cell ? (cell.row+.5)*h : snappedPoint?.y ?? filteredY;

  const isDwelling = dwellProgress > 0 && dwellProgress < 1;

  return (
    <>
    {debugGrid && <div aria-hidden="true" style={{position:'fixed',inset:0,display:'grid',pointerEvents:'none',zIndex:9998,
      gridTemplateColumns:`repeat(${cols},1fr)`,gridTemplateRows:`repeat(${rows},1fr)`}}>
      {Array.from({length:cols*rows},(_, index)=><div key={index} style={{border:'1px solid #29a9ff66',
        background:cell && cell.row*cols+cell.col===index?'#29a9ff22':undefined}}/>)}
    </div>}
    <div
      style={{
        position: 'fixed',
        left: `${Math.round(renderX)}px`,
        top: `${Math.round(renderY)}px`,
        transform: 'translate(-50%, -50%)',
        pointerEvents: 'none',
        zIndex: 9999,
        transition: snappedPoint ? 'transform 80ms ease-out' : 'transform 20ms linear',
      }}
      aria-hidden="true"
    >
      {/* Outer focus halo & Blue Selection Ring */}
      <div
        style={{
          position: 'relative',
          width: '42px',
          height: '42px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Background halo */}
        <div
          style={{
            position: 'absolute',
            width: '36px',
            height: '36px',
            borderRadius: '50%',
            border: isDwelling
              ? '3px solid #0088FF'
              : '2px solid rgba(255, 255, 255, 0.9)',
            backgroundColor: isDwelling
              ? 'rgba(0, 136, 255, 0.22)'
              : 'rgba(0, 136, 255, 0.1)',
            boxShadow: isDwelling
              ? '0 0 20px rgba(0, 136, 255, 0.95)'
              : '0 0 10px rgba(0, 136, 255, 0.55)',
            transform: isDwelling ? 'scale(1.2)' : 'scale(1.0)',
            transition: 'all 100ms ease-out',
          }}
        />

        {/* Circular SVG Blue (#0088FF) Gaze Progress Ring */}
        {dwellProgress > 0 && (
          <svg
            width="42"
            height="42"
            viewBox="0 0 42 42"
            data-testid="eye-cursor-progress-ring"
            style={{
              position: 'absolute',
              transform: 'rotate(-90deg)',
              pointerEvents: 'none',
            }}
          >
            <circle
              cx="21"
              cy="21"
              r="18"
              fill="none"
              stroke="#0088FF"
              strokeWidth="4"
              strokeDasharray="113.1"
              strokeDashoffset={113.1 * (1 - dwellProgress)}
              strokeLinecap="round"
              style={{
                filter: 'drop-shadow(0 0 8px rgba(0, 136, 255, 0.95))',
              }}
            />
          </svg>
        )}

        {/* Center dot */}
        <div
          style={{
            width: isDwelling ? '10px' : '8px',
            height: isDwelling ? '10px' : '8px',
            borderRadius: '50%',
            backgroundColor: isDwelling ? '#0088FF' : '#FFFFFF',
            border: '1.5px solid #FFFFFF',
            boxShadow: '0 0 10px rgba(0, 136, 255, 0.9)',
            transition: 'all 80ms ease-out',
          }}
        />
      </div>

      {/* Warning message if head pose is extreme */}
      {confidence.isPoseExtreme && confidence.reason && (
        <div
          style={{
            position: 'absolute',
            top: '44px',
            left: '50%',
            transform: 'translateX(-50%)',
            whiteSpace: 'nowrap',
            backgroundColor: 'rgba(15, 23, 42, 0.95)',
            color: '#FFFFFF',
            fontSize: '11px',
            fontWeight: 700,
            padding: '4px 10px',
            borderRadius: '6px',
            boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
            border: '1px solid rgba(255, 255, 255, 0.2)',
          }}
        >
          {confidence.reason}
        </div>
      )}
    </div>
    </>
  );
};
