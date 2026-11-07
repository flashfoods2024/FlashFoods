import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Google-registered students authenticate with Google only and therefore
    // have no password. Every password-based account still requires a hash.
    passwordHash: {
      type: String,
      required: function () {
        return !this.googleId;
      },
    },
    // Google's stable subject identifier (`sub`) — the long-term external
    // identity key. Sparse unique: password-only accounts simply have none.
    googleId: {
      type: String,
      default: undefined,
      index: { unique: true, sparse: true },
    },
    role: { type: String, enum: ["student", "vendor", "admin"], default: "student" },
    shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", default: null },
    phone: { type: String, trim: true, default: "" },
    isActive: { type: Boolean, default: true },
    disabledAt: { type: Date, default: null },
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
  },
  { timestamps: true }
);

export const User = mongoose.model("User", userSchema);
