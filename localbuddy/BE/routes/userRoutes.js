const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const { protect } = require("../middleware/auth");
const userController = require("../controllers/userController");
const upload = require("../middleware/upload");
const kycController = require("../controllers/kycController");

// Lấy hồ sơ của tài khoản đang đăng nhập.
router.get("/me", protect, userController.getMyProfile);
router.get("/me/buddy-profile", protect, userController.getMyBuddyProfile);

// Cập nhật hồ sơ của tài khoản đang đăng nhập.
router.patch("/me", protect, upload.any(), userController.updateMyProfile);

const kycInitializeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Bạn đã yêu cầu xác minh quá nhiều lần. Vui lòng thử lại sau." },
});

router.post("/me/kyc/initialize", protect, kycInitializeLimiter, kycController.initialize);
router.get("/me/kyc/status", protect, kycController.getStatus);

module.exports = router;
