import test from "node:test";
import assert from "node:assert/strict";
import { cloudinaryImageUrl } from "../../utils/cloudinary-url.js";

test("cloudinaryImageUrl adds f_auto,q_auto and optional width to Cloudinary URLs", () => {
  assert.equal(
    cloudinaryImageUrl("https://res.cloudinary.com/demo/image/upload/x.jpg", { width: 500 }),
    "https://res.cloudinary.com/demo/image/upload/x.jpg?f_auto,q_auto,w_500",
  );
  assert.equal(
    cloudinaryImageUrl("https://res.cloudinary.com/demo/image/upload/x.jpg?foo=1", { width: 240 }),
    "https://res.cloudinary.com/demo/image/upload/x.jpg?foo=1&f_auto,q_auto,w_240",
  );
  assert.equal(
    cloudinaryImageUrl("https://res.cloudinary.com/demo/image/upload/x.jpg"),
    "https://res.cloudinary.com/demo/image/upload/x.jpg?f_auto,q_auto",
  );
});

test("cloudinaryImageUrl leaves non-Cloudinary and empty URLs unchanged", () => {
  assert.equal(cloudinaryImageUrl("/icon.png", { width: 500 }), "/icon.png");
  assert.equal(cloudinaryImageUrl("/food-placeholder.svg", { width: 500 }), "/food-placeholder.svg");
  assert.equal(cloudinaryImageUrl(""), "");
  assert.equal(cloudinaryImageUrl(null), null);
  assert.equal(cloudinaryImageUrl(undefined), undefined);
});
