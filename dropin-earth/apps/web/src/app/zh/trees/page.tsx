import { TreePage, treeMetadata } from "@/components/trees/TreePage";

export const metadata = treeMetadata(true);

export default function Page() {
  return <TreePage zh={true} />;
}
