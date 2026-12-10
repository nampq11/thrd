import { z } from 'zod';

export const AttributionCodeSchema = z
  .string()
  .max(128)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
export const AttributionVisitIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .toLowerCase();

export type AttributionLanguage = 'vi' | 'en';

interface TrackedPost {
  campaignCode: string;
  postCode: string;
}

export interface AttributionHandoff extends TrackedPost {
  visitId: string;
  language: AttributionLanguage;
}

const source = 'threads';
const medium = 'organic_social';
const visitParam = 'thrd_visit';

function singleParameter(url: URL, key: string): string | undefined {
  const values = url.searchParams.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}

export function readTrackedPost(url: URL): TrackedPost | null {
  if (
    singleParameter(url, 'utm_source') !== source ||
    singleParameter(url, 'utm_medium') !== medium
  ) {
    return null;
  }
  const campaign = AttributionCodeSchema.safeParse(singleParameter(url, 'utm_campaign'));
  const post = AttributionCodeSchema.safeParse(singleParameter(url, 'utm_content'));
  return campaign.success && post.success
    ? { campaignCode: campaign.data, postCode: post.data }
    : null;
}

function setTrackingParams(url: URL, post: TrackedPost): void {
  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', medium);
  url.searchParams.set('utm_campaign', post.campaignCode);
  url.searchParams.set('utm_content', post.postCode);
}

export function marketingLandingLink(destination: URL, post: TrackedPost): string {
  const url = new URL(destination);
  setTrackingParams(url, post);
  url.searchParams.delete(visitParam);
  return url.href;
}

export function marketingAppLink(
  configuredAppUrl: URL,
  landingUrl: URL,
  language: AttributionLanguage,
  visitId: string
): string {
  const url = new URL(configuredAppUrl);
  for (const parameter of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', visitParam]) {
    url.searchParams.delete(parameter);
  }
  url.searchParams.set('lang', language);
  const post = readTrackedPost(landingUrl);
  const visit = AttributionVisitIdSchema.safeParse(visitId);
  if (post && visit.success) {
    setTrackingParams(url, post);
    url.searchParams.set(visitParam, visit.data);
  }
  return url.href;
}

export function readAttributionHandoff(url: URL): AttributionHandoff | null {
  const post = readTrackedPost(url);
  const visit = AttributionVisitIdSchema.safeParse(singleParameter(url, visitParam));
  const language = singleParameter(url, 'lang');
  return post && visit.success && (language === 'vi' || language === 'en')
    ? { ...post, visitId: visit.data, language }
    : null;
}

/** Replace links to the selected landing page, leaving other destinations intact. */
export function replaceLandingLinks(text: string, trackedUrl: string, post: TrackedPost): string {
  return text.replace(/https?:\/\/[^\s<>"`]+/giu, (match) => {
    // Preserve trailing prose punctuation when a shorter spelling resolves to the same link.
    let candidate = match;
    let matchedLength: number | undefined;
    for (let suffix = 0; candidate && suffix <= 8; suffix++) {
      try {
        if (marketingLandingLink(new URL(candidate), post) === trackedUrl) {
          matchedLength = candidate.length;
        }
      } catch {
        // A malformed fragment is ordinary post text.
      }
      if (!/[.!?,;:'\])}。？！、，；]$/u.test(candidate)) break;
      candidate = candidate.slice(0, -1);
    }
    return matchedLength === undefined ? match : trackedUrl + match.slice(matchedLength);
  });
}
