import { CanDeactivateFn, Routes } from '@angular/router';

import { Collection } from './collection/collection';
import { DetailsComponent } from './details/details.component';
import { FaqComponent } from './faq/faq.component';
import { PresskitComponent } from './presskit/presskit.component';
import { StartComponent } from './start/start.component';

/** Holds the reader on the start page while a mint runs. */
export const holdWhileMinting: CanDeactivateFn<StartComponent> = (start) => start.mayLeave();

export const ORDINAL_ROUTES: Routes = [
  { path: '',                           component: StartComponent,    title: 'Ordinal Cubes: mint your cube', canDeactivate: [holdWhileMinting] },
  { path: 'mint/:collectionSymbol',     component: StartComponent,    title: 'Ordinal Cubes: mint your cube', canDeactivate: [holdWhileMinting] },
  { path: 'inscription/:inscriptionId', component: DetailsComponent,  title: 'Ordinal Cubes: cube details', data: { hideBanner: true } },
  { path: 'collection/:symbol',         component: Collection,        title: 'Ordinal Cubes: collection' },
  { path: 'faq',                        component: FaqComponent,      title: 'Ordinal Cubes: FAQ' },
  { path: 'presskit',                   component: PresskitComponent, title: 'Ordinal Cubes: presskit' },
  { path: '**',                         component: StartComponent,    title: 'Ordinal Cubes', canDeactivate: [holdWhileMinting] },
];
