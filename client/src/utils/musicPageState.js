// Bootstrap metadata is needed by the two music overviews, not by settings,
// search or entity pages which load their own resources.
export function musicOverviewNeedsBootstrap({ activePage, activeRoute, isArtistDrawerOpen }) {
  return !isArtistDrawerOpen
    && (!activeRoute || activeRoute.type === 'page')
    && ['home', 'library'].includes(activePage);
}
