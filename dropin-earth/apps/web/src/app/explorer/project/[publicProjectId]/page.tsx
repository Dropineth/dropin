import { publicPageLocale } from "@/data/public-page-metadata";
import { publicExplorerRecordMetadata } from "@/data/public-explorer-metadata";
import { PublicExplorer } from "@/components/canopyproof/PublicExplorer";

type ExplorerProjectPageProps = {
  readonly params: Promise<{ readonly publicProjectId: string }>;
  readonly searchParams: Promise<{ lang?: string | string[] }>;
};

export async function generateMetadata({ params, searchParams }: ExplorerProjectPageProps) {
  const [{ publicProjectId }, { lang }] = await Promise.all([params, searchParams]);
  return publicExplorerRecordMetadata(publicProjectId, lang);
}

export default async function ExplorerProjectPage({
  params,
  searchParams,
}: ExplorerProjectPageProps) {
  const { publicProjectId } = await params;
  return <PublicExplorer initialPublicProjectId={publicProjectId} locale={publicPageLocale((await searchParams).lang)} />;
}
