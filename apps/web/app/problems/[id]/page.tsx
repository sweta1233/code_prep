import WorkspaceClient from '@/components/WorkspaceClient';

export default function ProblemPage({ params }: { params: { id: string } }) {
  return <WorkspaceClient problemId={params.id} />;
}
