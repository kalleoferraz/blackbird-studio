import { createContext, useContext } from 'react';
import { seesCosts } from '../../src/shared/costs.ts';
import type { Me, ProjectCard } from './types.ts';

/** Whether amounts of money show in the open project: as set for the member there, else as they chose in Account settings. */
export const CostsContext = createContext(false);
export const useCosts = () => useContext(CostsContext);
export const costsShown = (me: Me, p: Pick<ProjectCard, 'costs'> | null): boolean => !!p && seesCosts(p.costs, me.showCosts);
