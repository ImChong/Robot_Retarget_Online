import { createRouter, createWebHashHistory } from 'vue-router';
import { isPageReload, workflowRouteRedirect } from '@/lib/navigation';
import { checkDeploymentStale, isModuleLoadError, reloadOnceForStaleDeploy } from '@/lib/moduleLoader';
import { useMotionStore } from '@/stores/motion';
import { useRetargetStore } from '@/stores/retarget';
// Every visit (and every reload) lands on the BVH page, so it ships with the
// entry and is modulepreloaded instead of fetched after the router resolves.
import BvhViewerView from '@/views/BvhViewerView.vue';

const router = createRouter({
  // Hash history avoids 404s on GitHub Pages refresh/deep-link.
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/bvh' },
    {
      path: '/bvh',
      name: 'bvh',
      component: BvhViewerView,
    },
    {
      path: '/config',
      name: 'config',
      component: () => import('@/views/RetargetConfigView.vue'),
    },
    {
      path: '/preview',
      name: 'preview',
      component: () => import('@/views/RetargetPreviewView.vue'),
    },
    {
      path: '/postprocess',
      name: 'postprocess',
      component: () => import('@/views/MotionPostProcessView.vue'),
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'notFound',
      component: () => import('@/views/NotFoundView.vue'),
    },
  ],
});

router.beforeEach((to) => {
  const motion = useMotionStore();
  const retarget = useRetargetStore();
  return workflowRouteRedirect(to.name, motion.hasMotion, retarget.hasHistory);
});

router.onError((err) => {
  if (!isModuleLoadError(err)) return;
  void checkDeploymentStale().then((stale) => {
    if (stale) reloadOnceForStaleDeploy();
  });
});

// Pinia state is in-memory only — after a full reload, config/preview would be empty.
// Always land on BVH preview so the user can load motion again.
router.isReady().then(() => {
  if (!isPageReload()) return;
  if (router.currentRoute.value.name === 'bvh') return;
  void router.replace({
    name: 'bvh',
    query: router.currentRoute.value.query,
  });
});

export default router;
