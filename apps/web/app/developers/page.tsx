import type { Metadata } from 'next';
import DeveloperPortal from '@/components/DeveloperPortal';

export const metadata: Metadata = {
  title: 'API Keys — CodePrep',
  description:
    'The full CodePrep judge as a cloud API: problem parsing, hidden tests, sandboxed execution, verdicts and percentiles. Create a free key in 10 seconds.',
};

export default function DevelopersPage() {
  return <DeveloperPortal />;
}
