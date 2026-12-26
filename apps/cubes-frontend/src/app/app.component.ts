import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  Router,
  RouterOutlet,
} from '@angular/router';
import { filter, map, switchMap } from 'rxjs';

import { BannerComponent } from './layout/banner/banner.component';
import { FooterComponent } from './layout/footer/footer.component';
import { HeaderComponent } from './layout/header/header.component';
import { OpenSendsList } from './layout/open-sends';
import { CustomScrollService } from './custom-scroll.service';
import { focusClickedCube } from './shared/utils/cube-focus';

@Component({
  // Native element selector on purpose: this component IS the page's <body>.
  selector: 'body',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
  host: {
    'data-bs-theme': 'dark',
    '(click)': 'focusClickedCube($event)',
  },
  imports: [
    BannerComponent,
    FooterComponent,
    HeaderComponent,
    OpenSendsList,
    RouterOutlet,
  ],
})
export class AppComponent {
  customScroll = inject(CustomScrollService);

  router = inject(Router);

  protected readonly focusClickedCube = focusClickedCube;

  hideBanner = toSignal(
    this.router.events.pipe(
      filter((event: any) => event instanceof NavigationEnd),
      switchMap(() => {
        let route = this.router.routerState.root;
        while (route.firstChild) {
          route = route.firstChild;
        }
        return route.data;
      }),
      map((data) => !!data['hideBanner']),
    ),
    { initialValue: false },
  );
}
