import express from "express";
import { getCustomerProfile, logoutCustomer, updateCustomerProfile } from "../controllers/customerAuthController.js";
// import { verifyAccessToken } from "../middleware/authmiddleware.js";
import { deleteCustomerAvatar, getCustomerAvatar, updateCustomerAvatar } from "../controllers/customerAvatarController.js";
import { handleAvatarUpload } from "../middleware/handleAvatarUpload.js";
import { authenticateUser } from "../middleware/authmiddleware.js";
import { cancelCustomerBooking, createBooking, getBookingDetails, getCustomerBookingHistory, previewBooking, rescheduleCustomerBooking } from "../controllers/bookingController.js";
import { findProvidersForBooking } from "../controllers/Provider/matching/providerMatching.controller.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";



const router = express.Router();

// router.post("/registerCustomer", verifyFirebaseToken, registerCustomer);
router.get("/getCustomerProfile", authenticateUser, getCustomerProfile)
router.patch("/updateCustomerProfile", authenticateUser, updateCustomerProfile)
router.post("/logoutCustomer", authenticateUser, logoutCustomer)


router.get("/me/avatar", authenticateUser, getCustomerAvatar)
router.patch("/updateAvatar", authenticateUser, handleAvatarUpload, updateCustomerAvatar)
router.delete("/deleteAvatar", authenticateUser, deleteCustomerAvatar)



router.post("/bookings/preview", authenticateUser, previewBooking);
router.post("/bookings", authenticateUser, createBooking);

router.get("/getCustomerBookingHistory", authenticateUser, getCustomerBookingHistory)
router.get("/bookings/:bookingId", authenticateUser, getBookingDetails)
router.patch("/bookings/:bookingId/cancel", authenticateUser, cancelCustomerBooking)
router.patch("/bookings/:bookingId/reschedule", authenticateUser, rescheduleCustomerBooking)
router.post("/bookings/:bookingId/find-providers", authenticateUser, authorizeRoles("CUSTOMER"), findProvidersForBooking)




export default router;
