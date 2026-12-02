/**
 * IndiaTodayNewsService
 * Fetches real India Today RSS headlines directly from official RSS feeds.
 *
 * Important integrity & privacy rules:
 * - No third-party CORS proxies are used.
 * - No fabricated offline articles or synthetic current dates are ever returned.
 * - When direct RSS access is unavailable (e.g. offline or blocked by browser CORS
 *   without a local backend/extension feed helper), returns an explicit 'unavailable' state.
 */

export interface IndiaTodayArticle {
  id: string;
  title: string;
  source: string;
  category: string;
  publishedTime: string;
  publishedDate: string;
  url: string;
  imageUrl: string;
  paragraphs: string[];
}

export interface NewsFeedResult {
  status: 'live' | 'unavailable';
  articles: IndiaTodayArticle[];
  errorReason?: string;
  fetchedAt?: string;
}

const RSS_URLS = [
  'https://www.indiatoday.in/rss/home',
  'https://www.indiatoday.in/rss/1206584',
];

export class IndiaTodayNewsService {
  private static instance: IndiaTodayNewsService | null = null;
  private cachedArticles: IndiaTodayArticle[] = [];
  private lastFetchedTime: number = 0;
  private readonly CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes

  public static getInstance(): IndiaTodayNewsService {
    if (!IndiaTodayNewsService.instance) {
      IndiaTodayNewsService.instance = new IndiaTodayNewsService();
    }
    return IndiaTodayNewsService.instance;
  }

  private constructor() {}

  public clearCache(): void {
    this.cachedArticles = [];
    this.lastFetchedTime = 0;
  }

  public async getLatestHeadlinesResult(forceRefresh: boolean = false): Promise<NewsFeedResult> {
    const now = Date.now();
    if (!forceRefresh && this.cachedArticles.length > 0 && now - this.lastFetchedTime < this.CACHE_DURATION_MS) {
      return {
        status: 'live',
        articles: this.cachedArticles,
        fetchedAt: new Date(this.lastFetchedTime).toISOString(),
      };
    }

    let lastError = 'Live RSS feed could not be reached.';

    for (const rssUrl of RSS_URLS) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);

        const response = await fetch(rssUrl, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (response.ok) {
          const text = await response.text();
          const articles = this.parseRssXml(text);
          if (articles.length > 0) {
            this.cachedArticles = articles;
            this.lastFetchedTime = now;
            return {
              status: 'live',
              articles,
              fetchedAt: new Date(now).toISOString(),
            };
          }
          lastError = 'RSS feed returned no valid articles.';
        } else {
          lastError = `RSS endpoint returned HTTP ${response.status}.`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = `Direct RSS request unavailable (${msg}). Browser CORS or offline mode may block direct cross-origin RSS reads; open India Today directly in Chrome.`;
      }
    }

    return {
      status: 'unavailable',
      articles: [],
      errorReason: lastError,
    };
  }

  public async getLatestHeadlines(forceRefresh: boolean = false): Promise<IndiaTodayArticle[]> {
    const res = await this.getLatestHeadlinesResult(forceRefresh);
    return res.articles;
  }

  public parseRssXml(xmlText: string): IndiaTodayArticle[] {
    const articles: IndiaTodayArticle[] = [];
    try {
      const parsedItems: Array<{
        title: string;
        description: string;
        link: string;
        pubDateRaw: string;
        category: string;
        imageUrl: string;
      }> = [];

      if (typeof DOMParser !== 'undefined') {
        const parser = new DOMParser();
        const doc = parser.parseFromString(xmlText, 'text/xml');
        const items = doc.querySelectorAll('item');

        items.forEach((item, index) => {
          if (index >= 10) return;
          const title = item.querySelector('title')?.textContent?.trim() || '';
          const description = item.querySelector('description')?.textContent || '';
          const link = item.querySelector('link')?.textContent?.trim() || 'https://www.indiatoday.in';
          const pubDateRaw = item.querySelector('pubDate')?.textContent?.trim() || '';
          const category = item.querySelector('category')?.textContent?.trim() || 'Top Stories';

          let imageUrl = '';
          const mediaContent = item.querySelector('content[url]') || item.querySelector('[url]');
          if (mediaContent) imageUrl = mediaContent.getAttribute('url') || '';
          if (!imageUrl) {
            const enclosure = item.querySelector('enclosure');
            if (enclosure) imageUrl = enclosure.getAttribute('url') || '';
          }
          if (!imageUrl) {
            const imgMatch = description.match(/<img[^>]+src=["']([^"']+)["']/i);
            if (imgMatch) imageUrl = imgMatch[1];
          }
          parsedItems.push({ title, description, link, pubDateRaw, category, imageUrl });
        });
      } else {
        // Fallback XML item parser for Node/Vitest environments lacking DOMParser
        const itemMatches = xmlText.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
        const extractTag = (block: string, tag: string): string => {
          const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
          if (!m) return '';
          return m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1').trim();
        };
        for (const block of itemMatches.slice(0, 10)) {
          const title = extractTag(block, 'title');
          const description = extractTag(block, 'description');
          const link = extractTag(block, 'link') || 'https://www.indiatoday.in';
          const pubDateRaw = extractTag(block, 'pubDate');
          const category = extractTag(block, 'category') || 'Top Stories';
          const urlAttr = block.match(/<(?:media:content|enclosure)\b[^>]*\burl=["']([^"']+)["']/i);
          const imgMatch = description.match(/<img[^>]+src=["']([^"']+)["']/i);
          const imageUrl = (urlAttr && urlAttr[1]) || (imgMatch && imgMatch[1]) || '';
          parsedItems.push({ title, description, link, pubDateRaw, category, imageUrl });
        }
      }

      parsedItems.forEach(({ title, description, link, pubDateRaw, category, imageUrl }, index) => {
        if (!title || title.length < 5) return;

        // Parse real publish date without fabricating dates if missing
        let publishedDate = '';
        let publishedTime = 'Publication date unavailable';
        if (pubDateRaw) {
          const d = new Date(pubDateRaw);
          if (!isNaN(d.getTime())) {
            publishedDate = d.toLocaleDateString('en-IN', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            });
            const diffMs = Date.now() - d.getTime();
            const diffMin = Math.max(0, Math.floor(diffMs / 60000));
            if (diffMin < 60) publishedTime = `${diffMin} min ago`;
            else if (diffMin < 1440) publishedTime = `${Math.floor(diffMin / 60)} hr ago`;
            else publishedTime = `${Math.floor(diffMin / 1440)}d ago`;
          }
        }

        // Strip HTML from description — get clean readable text
        const cleanDesc = description
          .replace(/<[^>]*>/gm, ' ')
          .replace(/\s+/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .trim();

        const sentences = cleanDesc.match(/[^.!?]+[.!?]+/g) || (cleanDesc ? [cleanDesc] : []);
        const paragraphs: string[] = [];
        let currentPara = '';
        for (const s of sentences) {
          currentPara += s.trim() + ' ';
          if (currentPara.length > 180) {
            paragraphs.push(currentPara.trim());
            currentPara = '';
          }
        }
        if (currentPara.trim().length > 10) paragraphs.push(currentPara.trim());

        articles.push({
          id: `rss-${index}`,
          title,
          source: 'India Today',
          category: category.replace(/<[^>]*>/g, '').trim() || 'Top Stories',
          publishedTime,
          publishedDate,
          url: link,
          imageUrl,
          paragraphs: paragraphs.length > 0 ? paragraphs : (cleanDesc ? [cleanDesc] : [title]),
        });
      });
    } catch {
      // XML parse error
    }
    return articles;
  }
}
