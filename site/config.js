// Everything that changes between deployments of this site.
export const site = {
  // The gateway's public trial application endpoint. Its origin must also be
  // in the site's Content-Security-Policy (connect-src), and this site's origin
  // in the gateway's GLOSS_INVITE_APPLY_ORIGINS.
  applyEndpoint: "https://try.meetgloss.com/v1/invites/apply",
  // For people who already have an invitation.
  trialUrl: "https://try.meetgloss.com/v1",
  // Enable direct entry on the homepage once the full web app is deployed.
  webAppUrl: { show: false, url: "https://app.meetgloss.com" },
  contact: "trial@meetgloss.com",
  // The repository is still private: its link and the open-source lines stay
  // hidden until this is true.
  github: { show: false, url: "https://github.com/KaiyuanGONG/Gloss" },
  // Public Windows download. While false, the download buttons stay hidden and
  // the installer is only offered on the invite page. Set true once the
  // release is public: the hero and the Windows edition card then link here.
  download: { show: false, windowsUrl: "https://github.com/KaiyuanGONG/Gloss/releases/latest" },
};
