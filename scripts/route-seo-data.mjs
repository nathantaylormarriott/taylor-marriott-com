/**
 * Per-route SEO metadata for static prerender (postbuild-seo.mjs).
 * /contact and /for-muslims mirror index.html inline route SEO (seo-canonical, og:*, etc.).
 */
export const ORIGIN = 'https://taylor-marriott.com';

/** @typedef {{ path: string, title: string, description: string, canonical: string, breadcrumbName: string, webPageType?: string, webPageName: string, webPageDescription: string }} RouteSeo */

/** @type {RouteSeo[]} */
export const PRERENDER_ROUTES = [
  {
    path: '/contact',
    title: 'Contact Taylor-Marriott | Web Design & Digital Marketing | Midlands',
    description:
      'Contact Taylor-Marriott for web design, digital marketing, software development and digital infrastructure in the Midlands. Email hello@taylor-marriott.com or start a project conversation online.',
    canonical: `${ORIGIN}/contact`,
    breadcrumbName: 'Contact',
    webPageType: 'ContactPage',
    webPageName: 'Contact Taylor-Marriott',
    webPageDescription:
      'Get in touch with Taylor-Marriott for web design, digital marketing and digital infrastructure projects across the Midlands.',
  },
  {
    path: '/discovery-session',
    title: 'Discovery session — Taylor-Marriott',
    description:
      'Book a 30-minute discovery session with Taylor-Marriott: a focused conversation about your objectives and what is helping or holding back growth — web design, digital marketing and bespoke software for ambitious Midlands organisations.',
    canonical: `${ORIGIN}/discovery-session`,
    breadcrumbName: 'Discovery session',
    webPageName: 'Discovery session — Taylor-Marriott',
    webPageDescription:
      'Schedule a 30-minute discovery call about web design, digital marketing, software development and digital infrastructure.',
  },
  {
    path: '/for-muslims',
    title: 'For Muslims — Web Design & Digital Services | Taylor-Marriott',
    description:
      'Taylor-Marriott builds thoughtful websites, marketing and digital infrastructure for Muslim businesses and communities across the Midlands.',
    canonical: `${ORIGIN}/for-muslims`,
    breadcrumbName: 'For Muslims',
    webPageName: 'Taylor-Marriott for Muslims',
    webPageDescription:
      'Islamic-oriented digital studio services for Muslim businesses and communities in the Midlands.',
  },
  {
    path: '/terms',
    title: 'Terms — Taylor-Marriott',
    description:
      'Terms for Taylor-Marriott website services, including the one-off £299 local business website and the £39/month website plan, domain registration, renewals and payment.',
    canonical: `${ORIGIN}/terms`,
    breadcrumbName: 'Terms',
    webPageName: 'Terms of service',
    webPageDescription:
      'Terms covering Taylor-Marriott website offers, domain registration, renewals, cancellations and payment retry policy.',
  },
  {
    path: '/privacy',
    title: 'Privacy — Taylor-Marriott',
    description:
      'How Taylor-Marriott handles checkout and contact data: email, phone, domain choices and payment details processed via Stripe, Twilio and nathan@taylor-marriott.com.',
    canonical: `${ORIGIN}/privacy`,
    breadcrumbName: 'Privacy',
    webPageName: 'Privacy policy',
    webPageDescription:
      'Privacy information for data collected during checkout and project enquiries, and how to request a copy or deletion.',
  },
];

/**
 * @param {RouteSeo} route
 */
export function jsonLdExtrasForRoute(route) {
  const webPage = {
    '@type': route.webPageType || 'WebPage',
    '@id': `${route.canonical}#webpage`,
    url: route.canonical,
    name: route.webPageName,
    description: route.webPageDescription,
    isPartOf: { '@id': `${ORIGIN}/#website` },
    about: { '@id': `${ORIGIN}/#business` },
    inLanguage: 'en-GB',
  };
  const breadcrumbs = {
    '@type': 'BreadcrumbList',
    '@id': `${route.canonical}#breadcrumbs`,
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: `${ORIGIN}/`,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: route.breadcrumbName,
        item: route.canonical,
      },
    ],
  };
  return [webPage, breadcrumbs];
}