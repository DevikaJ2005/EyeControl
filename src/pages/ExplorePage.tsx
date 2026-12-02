/**
 * ExplorePage (/explore)
 * Combines real external website launchers (YouTube & India Today) with
 * live India Today RSS headlines (zero fabricated articles or curated demo video lists).
 */

import React, { useEffect, useState } from 'react';
import { DwellButton } from '../components/DwellButton';
import { IndiaTodayNewsService, IndiaTodayArticle } from '../services/IndiaTodayNewsService';
import { SpeechEngine } from '../speech/SpeechEngine';
import { openAppWindow } from '../utils/windowLauncher';
import {
  Newspaper,
  Youtube,
  ExternalLink,
  Volume2,
  Square,
  RotateCcw,
  Home,
} from 'lucide-react';

interface ExplorePageProps {
  onNavigateHome: () => void;
}

export const ExplorePage: React.FC<ExplorePageProps> = ({ onNavigateHome }) => {
  const [articles, setArticles] = useState<IndiaTodayArticle[]>([]);
  const [feedStatus, setFeedStatus] = useState<'loading' | 'live' | 'unavailable'>('loading');
  const [feedError, setFeedError] = useState<string>('');
  const [selectedIdx, setSelectedIdx] = useState<number>(0);

  const loadFeed = (force: boolean = false) => {
    setFeedStatus('loading');
    IndiaTodayNewsService.getInstance()
      .getLatestHeadlinesResult(force)
      .then((res) => {
        setArticles(res.articles);
        setFeedStatus(res.status);
        setFeedError(res.errorReason || '');
      });
  };

  useEffect(() => {
    loadFeed(false);
    return () => {
      SpeechEngine.getInstance().stop();
    };
  }, []);

  const currentArticle = articles[selectedIdx] ?? null;

  return (
    <div
      style={{
        maxWidth: '1320px',
        margin: '0 auto',
        padding: '24px 28px',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
        height: 'calc(100vh - 64px)',
        overflowY: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.6rem', fontWeight: 800, color: 'var(--text-primary)' }}>
            Explore Real Media &amp; News
          </h1>
          <p style={{ margin: '4px 0 0 0', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
            Launch real websites in Chrome or listen to live India Today RSS headlines when reachable.
          </p>
        </div>

        <DwellButton
          id="explore-btn-home"
          onClick={onNavigateHome}
          variant="sage"
          size="normal"
          ariaLabel="Return to Home Dashboard"
        >
          <Home size={18} />
          <span>Home</span>
        </DwellButton>
      </div>

      {/* Direct Real Website Launchers */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
        <DwellButton
          id="explore-launch-youtube"
          onClick={() => openAppWindow('https://www.youtube.com', 'YouTubeWindow')}
          variant="primary"
          size="large"
          ariaLabel="Open real YouTube website"
          style={{
            justifyContent: 'space-between',
            padding: '20px 24px',
            backgroundColor: '#DC2626',
            borderColor: '#DC2626',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <Youtube size={28} />
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontWeight: 800, fontSize: '1.15rem' }}>Open YouTube</div>
              <div style={{ fontSize: '0.85rem', opacity: 0.9 }}>Real youtube.com website</div>
            </div>
          </div>
          <ExternalLink size={20} />
        </DwellButton>

        <DwellButton
          id="explore-launch-indiatoday"
          onClick={() => openAppWindow('https://www.indiatoday.in', 'IndiaTodayWindow')}
          variant="primary"
          size="large"
          ariaLabel="Open real India Today website"
          style={{
            justifyContent: 'space-between',
            padding: '20px 24px',
            backgroundColor: '#1B3E6D',
            borderColor: '#1B3E6D',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <Newspaper size={28} />
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontWeight: 800, fontSize: '1.15rem' }}>Open India Today</div>
              <div style={{ fontSize: '0.85rem', opacity: 0.9 }}>Real indiatoday.in website</div>
            </div>
          </div>
          <ExternalLink size={20} />
        </DwellButton>
      </div>

      {/* Live RSS Headlines Section (Honest Online/Offline State) */}
      <section
        style={{
          flex: 1,
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          padding: '20px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
            Live India Today RSS Reader
          </h2>
          <DwellButton
            id="explore-btn-refresh-rss"
            onClick={() => loadFeed(true)}
            variant="surface"
            size="normal"
            ariaLabel="Refresh live headlines"
          >
            <RotateCcw size={16} />
            <span>Refresh</span>
          </DwellButton>
        </div>

        {feedStatus === 'loading' && (
          <p style={{ color: 'var(--text-secondary)', margin: 0 }}>Checking live India Today RSS feed...</p>
        )}

        {feedStatus === 'unavailable' && (
          <div data-testid="explore-feed-unavailable" style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            <strong>Live RSS feed unavailable:</strong> {feedError || 'Offline or blocked by browser CORS.'} Use the <strong>Open India Today</strong> button above to browse the real website directly.
          </div>
        )}

        {feedStatus === 'live' && currentArticle && (
          <div style={{ display: 'grid', gridTemplateColumns: '320px 1fr', gap: '16px', flex: 1 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', overflowY: 'auto' }}>
              {articles.map((art, idx) => (
                <DwellButton
                  key={art.id}
                  id={`explore-rss-${art.id}`}
                  onClick={() => setSelectedIdx(idx)}
                  variant={idx === selectedIdx ? 'primary' : 'surface'}
                  size="normal"
                  ariaLabel={`Select article: ${art.title}`}
                  style={{ textAlign: 'left', justifyContent: 'flex-start', padding: '10px 14px' }}
                >
                  <span style={{ fontSize: '0.9rem', fontWeight: 700 }}>{art.title}</span>
                </DwellButton>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>{currentArticle.title}</h3>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {currentArticle.source} • {currentArticle.publishedDate || currentArticle.publishedTime}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '1.05rem', lineHeight: 1.6 }}>
                {currentArticle.paragraphs.map((p, i) => (
                  <p key={i} style={{ margin: 0 }}>{p}</p>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: 'auto' }}>
                <DwellButton
                  id="explore-btn-speak"
                  onClick={() => SpeechEngine.getInstance().speak(currentArticle.paragraphs.join(' '))}
                  variant="primary"
                  size="normal"
                  ariaLabel="Read article aloud"
                >
                  <Volume2 size={18} />
                  <span>Read Aloud</span>
                </DwellButton>
                <DwellButton
                  id="explore-btn-stop-speak"
                  onClick={() => SpeechEngine.getInstance().stop()}
                  variant="surface"
                  size="normal"
                  ariaLabel="Stop reading aloud"
                >
                  <Square size={18} />
                  <span>Stop</span>
                </DwellButton>
                <DwellButton
                  id="explore-btn-open-article"
                  onClick={() => openAppWindow(currentArticle.url, 'IndiaTodayArticle')}
                  variant="sage"
                  size="normal"
                  ariaLabel="Open full article on India Today"
                >
                  <ExternalLink size={18} />
                  <span>Open Article</span>
                </DwellButton>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
