const jwt = require("jsonwebtoken");
const User = require("../models/User");

function isOnboardingRoute(req) {
  const route = `${req.baseUrl || ""}${req.path || ""}`.replace(/\/+$/, "");
  return (
    (route === "/api/users/me" && ["GET", "PATCH"].includes(req.method)) ||
    (route === "/api/users/me/kyc/initialize" && req.method === "POST") ||
    (route === "/api/users/me/kyc/status" && req.method === "GET") ||
    (route === "/api/users/me/buddy-profile" && req.method === "GET")
  );
}

function getOnboardingRequirements(user) {
  if (!["local", "traveler"].includes(user.role)) return null;

  const profileComplete = Boolean(
    user.fullName?.trim() &&
      user.phone?.trim() &&
      user.city?.trim() &&
      user.bio?.trim() &&
      user.languages?.length > 0 &&
      (user.role !== "local" || user.interests?.length > 0),
  );
  const requirements = {
    profile: user.role === "local" && !profileComplete,
    identity: user.kycStatus !== "Verified",
  };

  return requirements.profile || requirements.identity ? requirements : null;
}

async function protect(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer "))
      return res.status(401).json({ message: "Vui lòng đăng nhập." });
    const token = header.split(" ")[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);
    if (!user || user.status !== "Active")
      return res.status(401).json({ message: "Tài khoản không hoạt động." });
    req.user = user;

    const requirements = getOnboardingRequirements(user);
    if (requirements && !isOnboardingRoute(req)) {
      return res.status(403).json({
        code: "ONBOARDING_REQUIRED",
        message: "Vui lòng hoàn tất hồ sơ và xác minh danh tính trước khi sử dụng hệ thống.",
        requirements,
      });
    }

    next();
  } catch (e) {
    return res
      .status(401)
      .json({ message: "Token không hợp lệ hoặc đã hết hạn." });
  }
}
function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role))
      return res
        .status(403)
        .json({ message: "Bạn không có quyền thực hiện thao tác này." });
    next();
  };
}
module.exports = { protect, allowRoles, getOnboardingRequirements };
