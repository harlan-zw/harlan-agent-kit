import DefaultTheme from 'vitepress/theme'

export default {
  extends: DefaultTheme,
  enhanceApp({ router }) {
    // The static build has no server to receive visits.
    if (!import.meta.env.DEV || import.meta.env.SSR)
      return
    router.onAfterRouteChange = () => {
      navigator.sendBeacon('/__visit', location.pathname)
    }
  },
}
