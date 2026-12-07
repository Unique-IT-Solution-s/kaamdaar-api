export const authorizeProvider = (req, res, next) => {
  try {
    if (!req.user?.id || !req.user?.role) {
      return res.status(401).json({
        success: false,
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication required.",
      });
    }

    if (req.user.role !== "PROVIDER") {
      return res.status(403).json({
        success: false,
        code: "PROVIDER_ACCESS_REQUIRED",
        message: "Only providers can access this resource.",
      });
    }

    next();
  } catch (error) {
    console.error("Provider authorization error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_AUTHORIZATION_FAILED",
      message: "Unable to authorize provider access.",
    });
  }
};
