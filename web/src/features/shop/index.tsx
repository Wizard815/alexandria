import type { WebFeature } from '../registry.ts';
import ShopPresent from './ShopPresent.tsx';
import TableShops from './TableBlock.tsx';
import ShopsHome from './ShopsHome.tsx';
import NewItem from './NewItem.tsx';
import './shop.css';
import { lazy } from 'react';
const ItemsGM = lazy(() => import('./ItemsGM.tsx'));
const PlayerShop = lazy(() => import('./PlayerShop.tsx'));
const ShopsGM = lazy(() => import('./ShopsGM.tsx'));

const feature: WebFeature = {
  id: 'shop',
  gmRoutes: [{ path: 'shops', element: <ShopsGM /> }, { path: 'items', element: <ItemsGM /> }],
  playerRoutes: [{ path: 'shop', element: <PlayerShop /> }],
  gmNav: [{ to: 'shops' }, { to: 'items' }],
  playerNav: [{ to: 'shop', label: 'Shops', icon: 'fa-store' }],
  playerHome: [ShopsHome],
  overlay: ShopPresent,
  gmTable: [{ id: 'shops', label: 'Shops', zone: 'world', order: 10, component: TableShops }],
  slots: { newItem: NewItem },
};
export default feature;
