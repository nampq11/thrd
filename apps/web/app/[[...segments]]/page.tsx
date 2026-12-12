import { openMarketingWeb } from '@nampham1106/thrd/marketing';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { DraftReview, Drafts } from '../../components/drafts';
import { Login, Overview, Setup, Workspaces } from '../../components/overview';

export const dynamic = 'force-dynamic';

let marketing: ReturnType<typeof openMarketingWeb> | undefined;

function getMarketing() {
  return (marketing ??= openMarketingWeb(process.env));
}

export default async function WorkspacePage({
  params,
}: {
  params: Promise<{ segments?: string[] }>;
}) {
  const [{ segments = [] }, request] = await Promise.all([params, headers()]);
  const view = await getMarketing().view(
    request.get('cookie') ?? undefined,
    `/${segments.join('/')}`
  );
  switch (view.kind) {
    case 'login':
      return <Login />;
    case 'setup':
      return <Setup />;
    case 'home':
      return <Workspaces view={view} />;
    case 'workspace':
      return <Overview view={view} />;
    case 'drafts':
      return <Drafts view={view} />;
    case 'review':
      return <DraftReview view={view} />;
    case 'sign-in':
      redirect('/');
    case 'not-found':
      notFound();
  }
}
