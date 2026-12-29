import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { ComponentType } from 'react';
import { useApi } from '../app/context.ts';
import { useOrg } from '../org/index.ts';
import { NotFoundPage } from '../routes/NotFoundPage.tsx';
import { ForbiddenPage } from '../routes/Organizations.tsx';
import { PageError } from '../shell/Shell.tsx';
import { Loading } from './Events.tsx';
import { productionQuery, type ProductionDetail } from './queries.ts';

// The membership summary omits production-only grants. Check the detail
// response before mounting a child screen or starting its protected reads.
// Keeping the query observed also rechecks access on focus and time travel.
export function requireProductionCapability(
  capability: 'schedule:read' | 'rosters:read' | 'attendance:read',
  Screen: ComponentType<{ production: ProductionDetail }>,
) {
  return function ProductionAccess() {
    const { productionId } = useParams({ strict: false });
    const { data, error } = useQuery(
      productionQuery(useApi(), useOrg().id, productionId ?? ''),
    );
    if (error) return <PageError error={error} />;
    if (data === null) return <NotFoundPage />;
    if (!data) return <Loading />;
    // Successful production detail already establishes schedule:read.
    if (
      (capability === 'rosters:read' && !data.canReadRoster) ||
      (capability === 'attendance:read' && !data.canReadAttendance)
    )
      return <ForbiddenPage />;
    return <Screen production={data} />;
  };
}
