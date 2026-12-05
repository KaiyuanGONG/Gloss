// Everything that changes between deployments of this site.
export const site = {
  // The gateway's public trial application endpoint. Its origin must also be
  // in the site's Content-Security-Policy (connect-src), and this site's origin
  // in the gateway's GLOSS_INVITE_APPLY_ORIGINS.
  applyEndpoint: "https://try.meetgloss.com/v1/invites/apply",
  // For people who already have an invitation.
  trialUrl: "https://try.meetgloss.com",
  // Direct entry for returning users and people with their own API Key.
  webAppUrl: { show: true, url: "https://app.meetgloss.com" },
  contact: "trial@meetgloss.com",
  // Public open-source repository: shows GitHub links and Open-Source Local Build copy.
  github: { show: true, url: "https://github.com/KaiyuanGONG/Gloss" },
  douyin: { show: false, url: "https://www.douyin.com" },
  // Public Windows download. While false, the download buttons stay hidden and
  // the installer is only offered on the invite page. Set true once the
  // release is public: the hero and the Windows edition card then link here.
  download: { show: false, windowsUrl: "https://github.com/KaiyuanGONG/Gloss/releases/latest" },
};
